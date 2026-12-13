import * as THREE from 'three';

// 共有画面とスマホの両方で使う描画と音。
// receive(event, data) に入力を渡す。data.sourceId で端末を区別する(スマホ自身は 'local')。
export function createExperience({ onShake } = {}) {

    const LIME = new THREE.Color(0xb8ff1f);
    const WHITE = new THREE.Color(0xf2f2f2);
    const AGED = new THREE.Color(0xd6d6d6);   // 乾いた筆の色
    const BG = 0x151515;

    // ---------- Scene ----------
    const WORLD_H = 10;                       // ワールドの高さ(横幅は画面比率で決まる)
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    const PR = Math.min(devicePixelRatio, 2);
    renderer.setPixelRatio(PR);
    document.body.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BG);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
    let worldW = WORLD_H;

    function resize() {
      const w = innerWidth, h = innerHeight;
      renderer.setSize(w, h);
      worldW = WORLD_H * (w / h);
      camera.left = -worldW / 2; camera.right = worldW / 2;
      camera.top = WORLD_H / 2;  camera.bottom = -WORLD_H / 2;
      camera.updateProjectionMatrix();
    }
    addEventListener('resize', resize);
    resize();

    // 入力は 0..1 の座標。ワールド座標に変換する
    const toWorld = (x, y) => new THREE.Vector3((x - 0.5) * worldW, (0.5 - y) * WORLD_H, 0);
    const tmpA = new THREE.Color(), tmpB = new THREE.Color(), bgColor = new THREE.Color(BG);
    const smooth = k => k * k * (3 - 2 * k);

    // ---------- Voice: 点でできた球(音量で大きさと色が変わる) ----------
    // scene の最初の子にしておく(テストがこれを前提にしている)
    const blob = new THREE.Points(
      new THREE.IcosahedronGeometry(1, 6),
      new THREE.PointsMaterial({ color: WHITE, size: 1.8 * PR, sizeAttenuation: false, transparent: true, opacity: 0.85 })
    );
    blob.name = 'voice';
    blob.position.set(0, 0.9, -1);
    scene.add(blob);
    const voices = new Map();                 // 端末ごとの音量。合算して使う
    let voiceTarget = 0, voiceLevel = 0;

    // ---------- 点群の地形(背景。声で盛り上がる) ----------
    const T_ROWS = 46, T_COLS = 180;
    const terrainGeo = new THREE.BufferGeometry();
    const tPos = new Float32Array(T_ROWS * T_COLS * 3);
    const tCol = new Float32Array(T_ROWS * T_COLS * 3);
    for (let r = 0; r < T_ROWS; r++) {
      const depth = r / (T_ROWS - 1);                     // 0 = 手前(下), 1 = 奥(上)
      const b = 0.9 - depth * 0.65;
      for (let c = 0; c < T_COLS; c++) {
        const i = (r * T_COLS + c) * 3;
        tCol[i] = tCol[i + 1] = tCol[i + 2] = b;
      }
    }
    terrainGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    const terrain = new THREE.Points(terrainGeo, new THREE.PointsMaterial({ size: 1.6 * PR, sizeAttenuation: false, vertexColors: true }));
    terrain.frustumCulled = false;
    scene.add(terrain);

    function updateTerrain(t, boost) {
      for (let r = 0; r < T_ROWS; r++) {
        const depth = r / (T_ROWS - 1);
        const baseY = -WORLD_H / 2 + 0.25 + Math.pow(depth, 0.85) * WORLD_H * 0.42;
        const amp = (0.35 + boost * 1.8) * (1 - depth * 0.5);
        for (let c = 0; c < T_COLS; c++) {
          const u = c / (T_COLS - 1);
          const h = Math.sin(u * 7.1 + depth * 3.0 + t * 0.35) * 0.5
                  + Math.sin(u * 13.3 - depth * 5.2 + t * 0.23) * 0.3
                  + Math.sin(u * 23.0 + depth * 9.0 - t * 0.5) * 0.2;
          const i = (r * T_COLS + c) * 3;
          tPos[i] = (u - 0.5) * worldW * 1.04;
          tPos[i + 1] = baseY + (1 - Math.abs(h)) * amp;   // 1-|h| で尾根のような形になる
          tPos[i + 2] = -3 - depth;
        }
      }
      terrainGeo.attributes.position.needsUpdate = true;
    }

    // =====================================================================
    // Drawing
    //   1. 筆の線      : 指にほぼ即座に追従。先端は大きくふくらみ、離れるほど細い。描いた直後はライム → 乾いて白。残る
    //   2. にじみ      : 筆跡から墨が染み出すように、ベタ塗りの円が外へ広がって残る。ゆっくり描いた場所ほど大きい
    //   3. 水の粒      : 画面に漂う粒を、筆が水を掻くように押し流す。流された場所にとどまる
    //   4. しぶき(グオ): 速く振ると、しぶきが飛んで残る + 一瞬の粒子
    // 線・にじみ・しぶきは端末ごとに持ち、「描きなおす」でその端末の分だけ消す
    // =====================================================================
    const FOLLOW = 40;                 // 指への追従の速さ(大きいほど即座に追う)
    const BRUSH_MAX = 0.32;            // ゆっくり描いたときの太さ
    const BRUSH_MIN = 0.05;            // 速く描いたときの細さ
    const FAST = 30;                   // この速さ(ワールド単位/秒)以上を「速い」とする
    const DRY_TIME = 3000;             // ライムから白に乾くまでの時間(ms)
    const MAX_STROKE_POINTS = 1500, MAX_STROKES = 150;   // 50人が同時に描いても、すぐには消えない数
    const HEAD_SWELL = 1.8;            // 筆先のふくらみ(大きいほど先端が太い)
    const TAIL_THIN = 0.35;            // 先端から離れた部分の太さの割合(小さいほど細い)
    const BLEED_SPACING = 0.07;        // この距離ごとに、にじみが1つ生まれる
    const NOTE_SPACING = 0.9;          // この距離を進むごとに音が1つ鳴る
    const strokes = [];
    const active = new Map();          // 端末ごとの、描いている途中の線
    let drawActivity = 0, strokeTotal = 0;

    // --- 1. 筆の線 ---
    const strokeIndex = new Uint16Array((MAX_STROKE_POINTS - 1) * 6);   // 点 i と i+1 の左右の頂点で四角形を作る
    for (let i = 0; i < MAX_STROKE_POINTS - 1; i++) { const a = i * 2; strokeIndex.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6); }
    const ringGeo = new THREE.RingGeometry(0.2, 0.26, 48);
    const dotGeo = new THREE.CircleGeometry(0.07, 24);

    function newStroke(p, sourceId, hue) {
      if (strokes.length >= MAX_STROKES) {                  // 多すぎたら一番古い線から消す
        const old = strokes.shift();
        if (active.get(old.sourceId) === old) active.delete(old.sourceId);
        removeStroke(old);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_STROKE_POINTS * 2 * 3), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_STROKE_POINTS * 2 * 3), 3));
      geo.setIndex(new THREE.BufferAttribute(strokeIndex, 1));
      geo.setDrawRange(0, 0);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, color: LIME, side: THREE.DoubleSide }));
      mesh.name = 'stroke';
      mesh.userData.sourceId = sourceId;
      mesh.position.z = 0.1;
      mesh.frustumCulled = false;
      // その人の色(スマホの画面と同じ色)。色が無ければライム
      const color = typeof hue === 'number' ? new THREE.Color().setHSL(hue, 0.9, 0.6) : LIME.clone();
      // 指先の目印(リング + 点)。描いている間だけ表示する
      const marker = new THREE.Group();
      marker.add(new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color })));
      marker.add(new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color })));
      marker.position.set(p.x, p.y, 0.5);
      scene.add(mesh, marker);
      const s = { sourceId, color, mesh, marker, pos: p.clone(), vel: new THREE.Vector3(), target: p.clone(), pts: [], active: true, ended: 0,
                  speed: 0, w: BRUSH_MAX * 0.5, travelled: 0, bleedAcc: 0, swell: 1, lastBurst: 0, dirty: true };
      strokes.push(s);
      strokeTotal++;
      addBleed(p.x, p.y, BRUSH_MAX * 1.3, 1, performance.now(), sourceId);   // 筆を置いた瞬間の、大きなにじみ
      return s;
    }
    function endStroke(s) {
      if (!s.active) return;
      s.active = false; s.ended = performance.now(); s.dirty = true;   // dirty: 終わりをすぼめるために作り直す
      scene.remove(s.marker);
      s.marker.children.forEach(m => m.material.dispose());
    }
    function removeStroke(s) {
      endStroke(s);
      scene.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh.material.dispose();
    }

    function updateStroke(s, dt, now) {
      if (s.active) {
        const px = s.pos.x, py = s.pos.y;
        s.pos.lerp(s.target, 1 - Math.exp(-FOLLOW * dt));
        s.vel.set((s.pos.x - px) / dt, (s.pos.y - py) / dt, 0);
        const speed = s.vel.length();
        s.speed += (speed - s.speed) * Math.min(1, dt * 15);
        s.marker.position.set(s.pos.x, s.pos.y, 0.5);
        s.marker.scale.setScalar(1 + Math.min(1.5, s.speed * 0.04));

        const last = s.pts[s.pts.length - 1];
        const d = last ? Math.hypot(s.pos.x - last.x, s.pos.y - last.y) : Infinity;
        if (d > 0.025 && s.pts.length < MAX_STROKE_POINTS) {
          const slow = 1 - Math.min(1, s.speed / FAST);
          const wTarget = BRUSH_MIN + (BRUSH_MAX - BRUSH_MIN) * Math.pow(slow, 1.5);
          s.w += (wTarget - s.w) * 0.35;                    // 太さの変化をなめらかに
          s.pts.push({ x: s.pos.x, y: s.pos.y, w: s.w, b: 0.82 + Math.random() * 0.18 });
          s.dirty = true;
          if (last) {
            s.travelled += d; s.bleedAcc += d;
            if (s.bleedAcc >= BLEED_SPACING) { s.bleedAcc = 0; addBleed(s.pos.x, s.pos.y, s.w, slow, now, s.sourceId); }
            if (s.travelled >= NOTE_SPACING) { s.travelled = 0; playNote(s.pos.x / worldW + 0.5); }
          }
        }
        pushDust(s, speed, dt);
        if (s.speed > FAST && now - s.lastBurst > 160) { s.lastBurst = now; burst(s, speed); }   // グオ
        emitParticles(s, speed, dt);
      } else if (s.swell > 0) {
        s.swell = Math.max(0, s.swell - dt * 4);            // 離したら筆先のふくらみがすっと引く
        s.dirty = true;
      }

      // 描いている間はその人の色、離したら白へ乾いていく(誰が描いたかは、描いている間だけわかる)
      const age = s.active ? 0 : Math.min(1, (now - s.ended) / DRY_TIME);
      s.mesh.material.color.copy(s.color).lerp(AGED, smooth(age));
      if (s.dirty) { buildStroke(s); s.dirty = false; }
    }

    function buildStroke(s) {
      const pts = s.pts, n = pts.length;
      const pos = s.mesh.geometry.attributes.position.array;
      const col = s.mesh.geometry.attributes.color.array;
      for (let i = 0; i < n; i++) {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], p = pts[i];
        let nx = -(b.y - a.y), ny = b.x - a.x;              // 進行方向に垂直な向き
        const len = Math.hypot(nx, ny) || 1; nx /= len; ny /= len;
        const taper = Math.min(1, (i + 1) / 6) * (s.active ? 1 : Math.min(1, (n - i) / 6));   // 入りと抜きをすぼめる
        const fromHead = n - 1 - i;
        const head = s.swell * HEAD_SWELL * Math.exp(-fromHead / 7);           // 筆先のふくらみ
        const tail = TAIL_THIN + (1 - TAIL_THIN) * Math.exp(-fromHead / 35);  // 先端から離れるほど細く
        const w = p.w * taper * (tail + head);
        const k = i * 6;
        pos[k] = p.x + nx * w; pos[k + 1] = p.y + ny * w; pos[k + 2] = 0;
        pos[k + 3] = p.x - nx * w; pos[k + 4] = p.y - ny * w; pos[k + 5] = 0;
        col[k] = col[k + 1] = col[k + 2] = col[k + 3] = col[k + 4] = col[k + 5] = p.b;   // わずかな濃淡で筆のムラ
      }
      s.mesh.geometry.attributes.position.needsUpdate = true;
      s.mesh.geometry.attributes.color.needsUpdate = true;
      s.mesh.geometry.setDrawRange(0, Math.max(0, n - 1) * 6);
    }

    // --- 2. にじみ(ベタ塗りの円が、筆跡から外へ広がって残る) ---
    // 外側=暗いライム、内側=明るいライムの2層。重なった円がつながって、墨が染みたような形になる
    const BLEED_MAX = 16000;                                // 上限(超えたら古い順に上書き)
    const BLEED_OUTER = bgColor.clone().lerp(LIME, 0.28);
    const BLEED_INNER = bgColor.clone().lerp(LIME, 0.75);
    const bleedGeo = new THREE.CircleGeometry(1, 24);
    function bleedLayer(color, z, name) {
      const m = new THREE.InstancedMesh(bleedGeo, new THREE.MeshBasicMaterial({ color }), BLEED_MAX);
      m.name = name; m.count = 0; m.frustumCulled = false; m.position.z = z;
      scene.add(m);
      return m;
    }
    const bleedOuter = bleedLayer(BLEED_OUTER, 0.02, 'bleed-outer');
    const bleedInner = bleedLayer(BLEED_INNER, 0.04, 'bleed-inner');
    const bleeds = [];                                      // インスタンス番号 i のにじみ(端末ごとに消すため記録する)
    const bleeding = [];                                    // まだ広がっている途中のにじみ
    let bleedNext = 0;
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();

    function addBleed(x, y, w, slow, now, sourceId) {
      const amt = 0.6 + slow * 1.4;                         // ゆっくり描いた場所ほど、たくさんにじむ
      const j = 0.7 + Math.random() * 0.6;                  // 大きさのばらつきで輪郭を不規則にする
      const b = {
        sourceId, i: bleedNext, born: now, dur: 1200 + Math.random() * 1800 * amt,
        x: x + (Math.random() - 0.5) * w * 0.8, y: y + (Math.random() - 0.5) * w * 0.8,
        r0: w, rOut: w * (1.6 + 2.2 * amt) * j, rIn: w * (1.1 + 0.6 * amt) * j
      };
      const replaced = bleeds[b.i];
      if (replaced) { const k = bleeding.indexOf(replaced); if (k >= 0) bleeding.splice(k, 1); }
      bleeds[b.i] = b;
      bleedNext = (bleedNext + 1) % BLEED_MAX;
      bleedOuter.count = bleedInner.count = bleeds.length;
      bleeding.push(b);
      setBleed(b, 0);
    }
    function setBleed(b, k) {
      const e = 1 - Math.pow(1 - k, 3);                     // 最初は速く、だんだんゆっくり広がる
      ps.set(b.x, b.y, 0);
      sc.set(1, 1, 1).multiplyScalar(b.r0 + (b.rOut - b.r0) * e); sc.z = 1;
      bleedOuter.setMatrixAt(b.i, m4.compose(ps, q4, sc));
      sc.set(1, 1, 1).multiplyScalar(b.r0 * 0.8 + (b.rIn - b.r0 * 0.8) * e); sc.z = 1;
      bleedInner.setMatrixAt(b.i, m4.compose(ps, q4, sc));
    }
    const bleedProgress = (b, now) => Math.min(1, (now - b.born) / b.dur);
    function updateBleed(now) {
      if (!bleeding.length) return;
      for (let i = bleeding.length - 1; i >= 0; i--) {
        const b = bleeding[i], k = bleedProgress(b, now);
        setBleed(b, k);
        if (k >= 1) bleeding.splice(i, 1);
      }
      bleedOuter.instanceMatrix.needsUpdate = true;
      bleedInner.instanceMatrix.needsUpdate = true;
    }

    // --- 3. 水のように押し流される粒(全員で共有する) ---
    const D_N = 3500;
    const dGeo = new THREE.BufferGeometry();
    const dPos = new Float32Array(D_N * 3), dCol = new Float32Array(D_N * 3);
    const dVel = new Float32Array(D_N * 2), dEnergy = new Float32Array(D_N), dTouched = new Float32Array(D_N);
    dGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
    dGeo.setAttribute('color', new THREE.BufferAttribute(dCol, 3));
    const dust = new THREE.Points(dGeo, new THREE.PointsMaterial({ size: 1.8 * PR, sizeAttenuation: false, vertexColors: true }));
    dust.frustumCulled = false;
    scene.add(dust);
    const DUST_BASE = new THREE.Color(0x4a4a4a);

    function scatterDust() {
      for (let i = 0; i < D_N; i++) {
        dPos[i * 3] = (Math.random() - 0.5) * worldW;
        dPos[i * 3 + 1] = (Math.random() - 0.5) * WORLD_H;
        dPos[i * 3 + 2] = -2;
        dVel[i * 2] = dVel[i * 2 + 1] = 0;
        dEnergy[i] = dTouched[i] = 0;
      }
    }
    scatterDust();

    function pushDust(s, speed, dt) {
      if (speed < 0.5) return;
      const R = 0.5 + Math.min(1, speed / FAST) * 0.9, R2 = R * R;   // 速いほど広く掻く
      for (let i = 0; i < D_N; i++) {
        const dx = dPos[i * 3] - s.pos.x, dy = dPos[i * 3 + 1] - s.pos.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > R2) continue;
        const d = Math.sqrt(d2) || 1e-4;
        let f = 1 - d / R; f *= f;
        const k = Math.min(1, dt * 10) * f;
        // 筆の動きに引きずられる + 筆から外へ押しのけられる
        dVel[i * 2] += (s.vel.x * 0.7 - dVel[i * 2]) * k + (dx / d) * speed * f * dt * 2;
        dVel[i * 2 + 1] += (s.vel.y * 0.7 - dVel[i * 2 + 1]) * k + (dy / d) * speed * f * dt * 2;
        dEnergy[i] = Math.max(dEnergy[i], f);
        dTouched[i] = Math.min(1, dTouched[i] + f * 0.5);
      }
    }
    function updateDust(dt) {
      const drag = Math.exp(-2.5 * dt), fade = Math.exp(-1.5 * dt);
      for (let i = 0; i < D_N; i++) {
        dVel[i * 2] *= drag; dVel[i * 2 + 1] *= drag;
        dPos[i * 3] += dVel[i * 2] * dt; dPos[i * 3 + 1] += dVel[i * 2 + 1] * dt;
        dEnergy[i] *= fade;
        // 一度触れた粒は明るいまま残る(影響の跡)。触れた直後はライムに光る
        tmpA.copy(DUST_BASE).lerp(AGED, dTouched[i] * 0.75).lerp(LIME, dEnergy[i]);
        dCol[i * 3] = tmpA.r; dCol[i * 3 + 1] = tmpA.g; dCol[i * 3 + 2] = tmpA.b;
      }
      dGeo.attributes.position.needsUpdate = true;
      dGeo.attributes.color.needsUpdate = true;
    }

    // --- 4. しぶき(グオ) ---
    const DROP_MAX = 4000;
    const drops = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 14), new THREE.MeshBasicMaterial(), DROP_MAX);
    drops.name = 'drops';
    drops.setColorAt(0, LIME);                              // 色の属性を最初から用意しておく(後から作るとシェーダーに反映されないため)
    drops.count = 0;
    drops.frustumCulled = false;
    scene.add(drops);
    const dropRecs = [];                                    // インスタンス番号 i のしぶき(端末ごとに消すため記録する)
    let dropNext = 0;

    function setDrop(i, d) {
      ps.set(d.x, d.y, 0.12); sc.set(d.r, d.r, 1);
      drops.setMatrixAt(i, m4.compose(ps, q4, sc));
      drops.setColorAt(i, d.lime ? LIME : WHITE);
    }
    function burst(s, speed) {
      const dx = s.vel.x / speed, dy = s.vel.y / speed;
      const n = 6 + Math.floor(Math.random() * 8);
      for (let j = 0; j < n; j++) {
        const a = (Math.random() - 0.5) * 0.9;              // 進行方向から少し広がる
        const dist = (0.2 + Math.random() * 1.2) * Math.min(2, speed / FAST);
        const ex = dx * Math.cos(a) - dy * Math.sin(a), ey = dx * Math.sin(a) + dy * Math.cos(a);
        const d = { sourceId: s.sourceId, x: s.pos.x + ex * dist, y: s.pos.y + ey * dist, r: 0.012 + Math.random() * 0.05, lime: Math.random() < 0.7 };
        dropRecs[dropNext] = d;
        setDrop(dropNext, d);
        dropNext = (dropNext + 1) % DROP_MAX;
      }
      drops.count = dropRecs.length;
      drops.instanceMatrix.needsUpdate = true;
      drops.instanceColor.needsUpdate = true;
      emitParticles(s, speed, 0, 160);                       // 一瞬の粒子もまとめて飛ばす
    }

    // --- 一瞬の粒子(筆先から飛んで消える) ---
    const P_MAX = 9000, P_LIFE = 1.2;
    const P_SIZE = 5;                                       // 粒の大きさ(px)
    const P_RATE = 18;                                      // 粒の出る量(大きいほど多い)
    const dotTex = (() => {                                 // 粒を丸くするためのテクスチャ
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
      return new THREE.CanvasTexture(c);
    })();
    const pGeo = new THREE.BufferGeometry();
    const pPos = new Float32Array(P_MAX * 3), pCol = new Float32Array(P_MAX * 3);
    const pVel = new Float32Array(P_MAX * 2), pAge = new Float32Array(P_MAX);
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
    const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: P_SIZE * PR, sizeAttenuation: false, vertexColors: true, map: dotTex, alphaTest: 0.5 }));
    particles.frustumCulled = false;
    scene.add(particles);
    let pNext = 0;
    function resetParticles() { pAge.fill(P_LIFE); for (let i = 0; i < P_MAX; i++) pPos[i * 3] = 9999; }
    resetParticles();

    function emitParticles(s, speed, dt, extra = 0) {
      const count = Math.min(200, Math.floor(speed * dt * P_RATE + Math.random()) + extra);   // 速いほど多い
      for (let j = 0; j < count; j++) {
        const i = pNext; pNext = (pNext + 1) % P_MAX;
        const a = Math.random() * Math.PI * 2, r = 0.3 + Math.random() * (extra ? 4 : 1.5);
        pPos[i * 3] = s.pos.x; pPos[i * 3 + 1] = s.pos.y; pPos[i * 3 + 2] = 0.2;
        pVel[i * 2] = s.vel.x * (extra ? 0.5 * Math.random() : 0.25) + Math.cos(a) * r;
        pVel[i * 2 + 1] = s.vel.y * (extra ? 0.5 * Math.random() : 0.25) + Math.sin(a) * r;
        pAge[i] = Math.random() * 0.2;
      }
    }
    function updateParticles(dt) {
      const drag = Math.exp(-2.2 * dt);
      for (let i = 0; i < P_MAX; i++) {
        if (pAge[i] >= P_LIFE) continue;
        pAge[i] += dt;
        pVel[i * 2] *= drag; pVel[i * 2 + 1] *= drag;
        pPos[i * 3] += pVel[i * 2] * dt; pPos[i * 3 + 1] += pVel[i * 2 + 1] * dt;
        const life = Math.max(0, 1 - pAge[i] / P_LIFE);
        tmpB.copy(bgColor).lerp(life > 0.6 ? LIME : WHITE, life);
        pCol[i * 3] = tmpB.r; pCol[i * 3 + 1] = tmpB.g; pCol[i * 3 + 2] = tmpB.b;
        if (life === 0) pPos[i * 3] = 9999;
      }
      pGeo.attributes.position.needsUpdate = true;
      pGeo.attributes.color.needsUpdate = true;
    }

    // ある端末の線・にじみ・しぶきだけを消す。残りは詰め直す
    function clearDrawing(sourceId) {
      for (let i = strokes.length - 1; i >= 0; i--) {
        if (strokes[i].sourceId !== sourceId) continue;
        removeStroke(strokes[i]); strokes.splice(i, 1);
      }
      active.delete(sourceId);

      const now = performance.now();
      const keptBleeds = bleeds.filter(b => b.sourceId !== sourceId);
      for (let i = bleeding.length - 1; i >= 0; i--) if (bleeding[i].sourceId === sourceId) bleeding.splice(i, 1);
      bleeds.length = 0;
      keptBleeds.forEach((b, i) => { b.i = i; bleeds[i] = b; setBleed(b, bleedProgress(b, now)); });
      bleedNext = bleeds.length % BLEED_MAX;
      bleedOuter.count = bleedInner.count = bleeds.length;
      bleedOuter.instanceMatrix.needsUpdate = bleedInner.instanceMatrix.needsUpdate = true;

      const keptDrops = dropRecs.filter(d => d.sourceId !== sourceId);
      dropRecs.length = 0;
      keptDrops.forEach((d, i) => { dropRecs[i] = d; setDrop(i, d); });
      dropNext = dropRecs.length % DROP_MAX;
      drops.count = dropRecs.length;
      drops.instanceMatrix.needsUpdate = true;
      drops.instanceColor.needsUpdate = true;

      if (!strokes.length) { scatterDust(); resetParticles(); }   // 誰の線も残っていなければ、粒も元に戻す
    }

    // ---------- Shake: ライムのグリッチバー + 画面の揺れ ----------
    const bars = [];
    const barGeo = new THREE.PlaneGeometry(1, 1);
    let shakeEnergy = 0;

    function glitch(strength) {
      const n = 2 + Math.round(strength * 6);
      for (let i = 0; i < n; i++) {
        const lime = Math.random() < 0.7;
        const mat = new THREE.MeshBasicMaterial({ color: lime ? LIME : WHITE, transparent: true, opacity: lime ? 0.9 : 0.5 });
        const bar = new THREE.Mesh(barGeo, mat);
        bar.name = 'glitch';
        const tall = Math.random() < 0.7;                 // 縦長が多め、たまに横長
        bar.scale.set(tall ? 0.05 + Math.random() * 0.5 : 1 + Math.random() * 3, tall ? 0.6 + Math.random() * WORLD_H * 0.5 : 0.04 + Math.random() * 0.08, 1);
        bar.position.set((Math.random() - 0.5) * worldW, (Math.random() - 0.5) * WORLD_H, -0.5);
        bar.userData = { born: performance.now(), life: 150 + Math.random() * 350 + strength * 200 };
        scene.add(bar);
        bars.push(bar);
      }
      shakeEnergy = Math.max(shakeEnergy, strength);
      onShake?.(strength);                                  // 共有画面は HUD のブロックもずらす
    }

    // ---------- Sound (Tone.js) ----------
    // ブラウザは操作があるまで音を出せないので、最初のクリックで開始する
    const PENTATONIC = ['C4', 'D4', 'E4', 'G4', 'A4', 'C5', 'D5', 'E5', 'G5', 'A5'];
    let audio = null;       // 開始前は null。null の間は音を鳴らさない

    async function startAudio() {
      if (audio) return;
      await Tone.start();
      const limiter = new Tone.Limiter(-3).toDestination();
      // 描く: 一定の距離ごとにやさしい音。x 位置で音程が決まる(ペンタトニックなので重なっても濁らない)
      const pluck = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.005, decay: 0.3, sustain: 0, release: 0.6 }
      }).connect(new Tone.Reverb({ decay: 2.5, wet: 0.35 }).connect(limiter));
      pluck.maxPolyphony = 8;
      pluck.volume.value = -10;
      // 振る: 低い「ブーン」。振りの強さに音量とフィルターを連動させる
      const filter = new Tone.Filter(200, 'lowpass').connect(limiter);
      const drone = new Tone.Gain(0).connect(filter);
      const osc = new Tone.Oscillator('A1', 'sawtooth').connect(drone);
      osc.start();
      audio = { pluck, drone, filter };
    }

    function playNote(x) {
      if (!audio) return;
      x = Math.min(1, Math.max(0, x));
      const note = PENTATONIC[Math.min(PENTATONIC.length - 1, Math.floor(x * PENTATONIC.length))];
      audio.pluck.triggerAttackRelease(note, '8n', undefined, 0.5 + Math.random() * 0.3);
    }

    // ---------- 入力 ----------
    function receive(event, d = {}) {
      const sourceId = d.sourceId || 'local';
      if (event === 'voice') { voices.set(sourceId, d.volume); return; }
      if (event === 'shake') { if (d.strength > 0) glitch(d.strength); return; }
      if (event === 'source-left') {
        const s = active.get(sourceId);
        if (s) endStroke(s);
        active.delete(sourceId); voices.delete(sourceId); return;
      }
      if (event === 'draw-clear') { clearDrawing(sourceId); return; }
      if (event !== 'draw') return;
      drawActivity = Math.min(1, drawActivity + 0.12);
      const p = toWorld(d.x, d.y);
      let current = active.get(sourceId);
      if (d.type === 'start') {
        if (current) endStroke(current);
        active.set(sourceId, newStroke(p, sourceId, d.hue)); playNote(d.x); return;
      }
      if (!current) return;                                 // start を取りこぼした場合は無視
      current.target.copy(p);                               // 筆先はこの位置を追いかける
      if (d.type === 'end') { endStroke(current); active.delete(sourceId); }
    }

    // HUD 用の数値
    const stats = () => ({ draw: drawActivity, voice: Math.min(1, voiceLevel), shake: Math.min(1, shakeEnergy), strokes: strokeTotal });

    // ---------- Loop ----------
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      const dt = clock.getDelta(), t = clock.elapsedTime, now = performance.now();
      const sdt = Math.min(Math.max(dt, 1e-4), 1 / 30);     // タブ復帰時などの大きな dt で動きが暴れないようにする

      voiceTarget = 0;                                      // 全端末の音量を合算する(上限 1)
      for (const [id, volume] of voices) {
        voiceTarget += volume;
        const next = volume * Math.pow(0.15, dt);           // 入力が止まったら自然に静まる
        if (next < 0.001) voices.delete(id); else voices.set(id, next);
      }
      voiceTarget = Math.min(1, voiceTarget);
      voiceLevel += (voiceTarget - voiceLevel) * Math.min(1, dt * 10);
      updateTerrain(t, voiceLevel);
      blob.scale.setScalar(0.8 + voiceLevel * 4.5);
      blob.rotation.x = t * 0.2; blob.rotation.y = t * 0.3;
      blob.material.color.copy(WHITE).lerp(LIME, Math.min(1, voiceLevel * 2));

      for (const s of strokes) updateStroke(s, sdt, now);
      updateBleed(now);
      updateDust(sdt);
      updateParticles(sdt);

      for (let i = bars.length - 1; i >= 0; i--) {
        const b = bars[i], k = (now - b.userData.born) / b.userData.life;
        if (k >= 1) { scene.remove(b); b.material.dispose(); bars.splice(i, 1); continue; }
        b.visible = Math.random() > 0.15;                   // ちらつき
        b.material.opacity *= 0.97;
      }

      if (audio) {                                          // 振りの強さ → ブーンの音量と明るさ
        audio.drone.gain.rampTo(Math.min(0.5, shakeEnergy * 0.6), 0.05);
        audio.filter.frequency.rampTo(200 + shakeEnergy * 1500, 0.05);
      }

      shakeEnergy *= Math.pow(0.02, dt);
      drawActivity *= Math.pow(0.3, dt);
      camera.position.x = (Math.random() - 0.5) * shakeEnergy * 0.5;
      camera.position.y = (Math.random() - 0.5) * shakeEnergy * 0.5;

      renderer.render(scene, camera);
    });

    return { canvas: renderer.domElement, receive, startAudio, stats };
}
