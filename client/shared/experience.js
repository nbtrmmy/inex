import * as THREE from 'three';

// 共有画面とスマホの両方で使う描画と音。
// receive(event, data) に入力を渡す。data.sourceId で端末を区別する(スマホ自身は 'local')。
export function createExperience({ onShake } = {}) {
  const LIME = new THREE.Color(0xb8ff1f);
  const WHITE = new THREE.Color(0xf2f2f2);
  const AGED = new THREE.Color(0xd6d6d6); // 乾いた筆の色
  const BG = 0x151515;

  // ---------- Scene ----------
  const WORLD_H = 10; // ワールドの高さ(横幅は画面比率で決まる)
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  const PR = Math.min(devicePixelRatio, 2);
  renderer.setPixelRatio(PR);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  let worldW = WORLD_H;

  function resize() {
    const w = innerWidth,
      h = innerHeight;
    renderer.setSize(w, h);
    worldW = WORLD_H * (w / h);
    camera.left = -worldW / 2;
    camera.right = worldW / 2;
    camera.top = WORLD_H / 2;
    camera.bottom = -WORLD_H / 2;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  // 入力は 0..1 の座標。ワールド座標に変換する
  // 入力は「地面を見下ろした」パースに変換する: 画面の下 = 手前(広く大きい)、上 = 奥(中央へ細く詰まり、水平線に近づく)
  const HORIZON_Y = 5; // 水平線の高さ(ワールド座標)。奥へ行くほどここへ近づく
  const PERSP_K = 12; // パースの強さ(大きいほど奥が強く詰まる)
  const PERSP_X = 2.4; // 奥で横幅がどれだけ詰まるか(奥の端で 1/(1+この値))
  const NEAR_Y = -3.5; // 手前の端(iPhone の一番下が着く高さ。画面の下端 -5 より上にして、地形の手前の列を前に残す)
  const FAR_Y = HORIZON_Y - (HORIZON_Y - NEAR_Y) / (1 + PERSP_K); // 奥の端(iPhone の一番上が行く所)
  const toWorld = (x, y) => {
    const t = 1 - y; // 0 = 手前(iPhone の下) → 1 = 奥(iPhone の上)
    const wy = HORIZON_Y - (HORIZON_Y - NEAR_Y) / (1 + PERSP_K * t);
    return new THREE.Vector3((x - 0.5) * worldW / (1 + PERSP_X * t), wy, 0);
  };
  const tmpC = new THREE.Color(),
    tmpA = new THREE.Color(),
    tmpB = new THREE.Color(),
    bgColor = new THREE.Color(BG);
  const smooth = (k) => k * k * (3 - 2 * k);

  // ---------- 奥行き: 画面の下 = 手前、上 = 奥 ----------
  // iPhone の下側に描くと画面の手前に、上側に描くと奥に出る。手前ほど大きく明るく、奥ほど小さく暗い。
  // z は地形の行と同じ式なので、奥の線は地形のドットの向こうに回り込み、手前の線はドットの前に出る
  const DEPTH_SIZE = [0.13, 2.2]; // 大きさの倍率(奥, 手前)
  const DEPTH_LIGHT = [0.12, 0.95]; // 明るさの倍率(奥, 手前)
  const clamp01 = (k) => Math.min(1, Math.max(0, k));
  const nearAt = (y) => clamp01((FAR_Y - y) / (FAR_Y - NEAR_Y)); // 1 = 手前(画面の下), 0 = 奥(画面の上)
  const sizeAt = (y) => DEPTH_SIZE[0] + nearAt(y) * (DEPTH_SIZE[1] - DEPTH_SIZE[0]);
  const lightAt = (y) => DEPTH_LIGHT[0] + nearAt(y) * (DEPTH_LIGHT[1] - DEPTH_LIGHT[0]);
  const zAt = (y) => -2.9 - Math.pow(clamp01((y + WORLD_H / 2 - 0.25) / (WORLD_H * 0.42)), 1 / 0.85);

  // 声の合計(背景の地形と HUD に使う)。息そのものは下の「Voice: 口から出る息」
  let voiceTarget = 0,
    voiceLevel = 0;

  // ---------- 点群の地形(背景。声で盛り上がる) ----------
  const T_ROWS = 46,
    T_COLS = 180;
  const terrainGeo = new THREE.BufferGeometry();
  const tPos = new Float32Array(T_ROWS * T_COLS * 3);
  const tCol = new Float32Array(T_ROWS * T_COLS * 3);
  for (let r = 0; r < T_ROWS; r++) {
    const depth = r / (T_ROWS - 1); // 0 = 手前(下), 1 = 奥(上)
    const b = 0.9 - depth * 0.65;
    for (let c = 0; c < T_COLS; c++) {
      const i = (r * T_COLS + c) * 3;
      tCol[i] = tCol[i + 1] = tCol[i + 2] = b;
    }
  }
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
  const terrain = new THREE.Points(
    terrainGeo,
    new THREE.PointsMaterial({
      size: 1.6 * PR,
      sizeAttenuation: false,
      vertexColors: true,
    })
  );
  terrain.frustumCulled = false;
  scene.add(terrain);

  function updateTerrain(t, boost) {
    for (let r = 0; r < T_ROWS; r++) {
      const depth = r / (T_ROWS - 1);
      const baseY = -WORLD_H / 2 + 0.25 + Math.pow(depth, 0.85) * WORLD_H * 0.42;
      const amp = (0.35 + boost * 1.8) * (1 - depth * 0.5);
      for (let c = 0; c < T_COLS; c++) {
        const u = c / (T_COLS - 1);
        const h =
          Math.sin(u * 7.1 + depth * 3.0 + t * 0.35) * 0.5 +
          Math.sin(u * 13.3 - depth * 5.2 + t * 0.23) * 0.3 +
          Math.sin(u * 23.0 + depth * 9.0 - t * 0.5) * 0.2;
        const i = (r * T_COLS + c) * 3;
        tPos[i] = (u - 0.5) * worldW * 1.04;
        tPos[i + 1] = baseY + (1 - Math.abs(h)) * amp; // 1-|h| で尾根のような形になる
        tPos[i + 2] = -3 - depth;
        // 尾根は明るく谷は暗く、奥と左右の端は闇に溶ける。声が大きいと尾根の先がライムを帯びる
        const crest = 1 - Math.abs(h); // 0..1(1 = 尾根の頂)
        const edge = Math.min(1, Math.min(u, 1 - u) * 6); // 左右の端 1/6 で消える
        let b = (0.18 + crest * crest * 0.82) * (1 - depth * 0.7) * (0.35 + edge * 0.65);
        const lime = Math.max(0, crest - 0.7) * Math.min(1, boost * 1.5) * 1.6;
        tCol[i] = b * (1 - lime * 0.35);
        tCol[i + 1] = b;
        tCol[i + 2] = b * (1 - lime * 0.85);
      }
    }
    terrainGeo.attributes.position.needsUpdate = true;
    terrainGeo.attributes.color.needsUpdate = true;
  }

  // =====================================================================
  // Drawing: 彗星(見た目のルールは development のリファレンス: 黒〜グレーの点 + ライムの差し色)
  //   1. 頭(核と光) : 指先に白い核と、ぼんやりした光。速いほど光が大きい。リングはその人の色
  //   2. 尾          : 描いた軌跡そのものが尾になる。核のすぐ後ろが太く明るく、遠いほど細く暗い。
  //                    速いほど尾が長い。離すと尾が縮む。線は残さず、通った跡は煙で見せる
  //   3. 塵の尾      : 核から粒がこぼれ、「太陽風」に少しずつ流されて曲がった尾になる(消える)
  //   4. 塵の跡      : 通った道に細かい点が残る(点描のテクスチャ。ゆっくり描くほど広く散る)
  //   5. 分裂(グオ)  : 速く描くと核が割れて破片が飛び、それぞれ小さな尾を引いて、止まった場所にライムの欠片が残る
  //   背景の星       : 彗星が近くを通ると押し流され、光る。触れた星は明るいまま残る
  // 線・塵の跡・欠片は端末ごとに持ち、「描きなおす」でその端末の分だけ消す
  // =====================================================================
  // 慣性: 頭は指にバネでつながっている。重さがあるので、急に曲がると少し外へふくらみ、止めると少し行き過ぎて戻る
  const SPRING_W = 13; // バネの強さ(大きいほど指にぴったり。小さいほど重くゆったり)
  const SPRING_DAMP = 0.55; // 減衰(1 で行き過ぎなし。小さいほどびよんと揺れる)
  // 指を離したあと: 離した位置の少し先まで勢いで流れて、すっと止まる
  const GLIDE_REACH = 0.05; // 離した瞬間の速さ × この秒数ぶん先まで流れる(大きいほど遠く)
  const GLIDE_STOP = 0.15; // この速さまで落ちたら終わり
  const GLIDE_MAX = 900; // 最長で流れる時間(ms)
  const FAST = 30; // この速さ(ワールド単位/秒)以上を「速い」とする
  const DRY_TIME = 3000; // その人の色から灰色に乾くまでの時間(ms)
  const MAX_STROKE_POINTS = 1500,
    MAX_STROKES = 150; // 50人が同時に描いても、すぐには消えない数
  const LINE_W = 0.02; // 残る芯の線の太さ(半分の幅)。大胆な太さは煙の跡で出す
  const HEAD_R = 0.32; // 彗星の頭(光の塊)の大きさ。指で触っている部分なので大きく見せる
  const TAIL_W = HEAD_R * 1.5; // 尾の付け根の太さ(半分の幅)。頭の光の円(= 煙があける穴)と同じにして、境目を出さない
  const TAIL_STEP = 0.06; // 尾の光の玉を置く間隔(小さいほどなめらか)
  const TAIL_GAIN = 1.2; // 尾の明るさ
  const TAIL_MIN = 2.4,
    TAIL_MAX = 5.5; // 尾の長さ(ワールド単位)。ゆっくり → 短い、速い → 長い
  const TAIL_TINT = 0.6; // 尾にその人の色をどれだけ混ぜるか(0 = 白, 1 = その人の色)
  const LINE_B = 0.75; // 残る線の明るさ(0..1)。太さは一定にして、変化は明るさで出す: ゆっくり → くっきり、速い → かすれて薄い
  const LINE_CAP = 0.6; // 跡の入りと抜きを、この距離でまるくすぼめる
  const strokes = [];
  const active = new Map(); // 端末ごとの、描いている途中の線
  let drawActivity = 0,
    strokeTotal = 0;

  // 光と粒のテクスチャ
  const glowTex = (() => {
    // 中心が明るく、外へぼける円
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.15, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.12)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const dotTex = (() => {
    // 粒を丸くするためのテクスチャ
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(32, 32, 30, 0, Math.PI * 2);
    g.fill();
    return new THREE.CanvasTexture(c);
  })();

  const discTex = (() => {
    // 中まで光で満たされ、ふちだけやわらかく消える円(煙をよけてあいた穴を満たす)
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.75)');
    grad.addColorStop(0.85, 'rgba(255,255,255,0.45)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const softTex = (() => {
    // 尾の光の玉。中心から外へなだらかに消える
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();

  // --- 1, 2. 頭と尾 ---
  const strokeIndex = new Uint16Array((MAX_STROKE_POINTS - 1) * 6); // 点 i と i+1 の左右の頂点で四角形を作る
  for (let i = 0; i < MAX_STROKE_POINTS - 1; i++) {
    const a = i * 2;
    strokeIndex.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
  }
  const haloGeo = new THREE.PlaneGeometry(1, 1);

  function newStroke(p, sourceId, hue) {
    if (strokes.length >= MAX_STROKES) {
      // 多すぎたら一番古い線から消す
      const old = strokes.shift();
      if (active.get(old.sourceId) === old) active.delete(old.sourceId);
      removeStroke(old);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_STROKE_POINTS * 2 * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_STROKE_POINTS * 2 * 3), 3));
    geo.setIndex(new THREE.BufferAttribute(strokeIndex, 1));
    geo.setDrawRange(0, 0);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        color: LIME,
        side: THREE.DoubleSide,
      })
    );
    mesh.name = 'stroke';
    mesh.userData.sourceId = sourceId;
    mesh.position.z = 0.1;
    mesh.frustumCulled = false;
    mesh.visible = false; // 試し: 線は出さず、跡は煙だけで見せる
    // その人の色(スマホの画面と同じ色)。色が無ければライム
    const color = typeof hue === 'number' ? new THREE.Color().setHSL(hue, 0.9, 0.6) : LIME.clone();
    // 尾: やわらかい光の玉を軌跡に沿って重ねる(帯にすると、急に曲がった所でギザギザになるため)
    const tail = new THREE.InstancedMesh(
      haloGeo,
      new THREE.MeshBasicMaterial({
        map: softTex,
        color: WHITE.clone().lerp(color, TAIL_TINT),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
      Math.ceil(TAIL_MAX / TAIL_STEP) + 2
    );
    tail.setColorAt(0, WHITE); // 玉ごとの明るさを持たせる(後から作るとシェーダーに反映されないため最初に用意)
    tail.count = 0;
    tail.name = 'tail';
    tail.position.z = 0;
    tail.frustumCulled = false;
    // 彗星の頭(comet-fire の写真): 光の塊。外側の光(その人の色を少し) + 白い光 + 真っ白な芯を重ねる
    const marker = new THREE.Group();
    const glow = (c) =>
      new THREE.Mesh(
        haloGeo,
        new THREE.MeshBasicMaterial({
          map: glowTex,
          color: c,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
    const halo = glow(WHITE.clone().lerp(color, 0.35));
    const body = glow(WHITE.clone().multiplyScalar(0.9));
    const core = glow(WHITE);
    const disc = glow(WHITE.clone().lerp(color, 0.2).multiplyScalar(0.5));
    disc.material.map = discTex;
    disc.scale.setScalar(TAIL_W * 2); // 中の光の円。尾の付け根と同じ太さにして、境目を出さない
    disc.position.z = 0;
    body.scale.setScalar(HEAD_R * 3);
    core.scale.setScalar(HEAD_R * 2);
    // 頭の進む先にだけ見える、粒の半円。画面に煙がまだ無くても見えるように自分で持つ(煙を押しのけた粒はこれに重なる)
    const ringPos = new Float32Array(RING_N * 3);
    const ringCol = new Float32Array(RING_N * 3);
    const ringGeo = new THREE.BufferGeometry();
    ringGeo.setAttribute('position', new THREE.BufferAttribute(ringPos, 3));
    ringGeo.setAttribute('color', new THREE.BufferAttribute(ringCol, 3));
    const ring = new THREE.Points(
      ringGeo,
      new THREE.PointsMaterial({
        color: WHITE.clone().lerp(color, 0.15),
        vertexColors: true,
        size: 1.4 * PR,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    ring.userData.seed = Array.from({ length: RING_N }, () => ({
      a: (Math.random() - 0.5) * Math.PI * 1.12, // 進む向きを中心に、前側の半円(少しだけ横まで回り込む)
      r: Math.random() * Math.random() * 0.18, // ふちから外側へのばらつき(内側には出さない)
      ph: Math.random() * Math.PI * 2,
      sp: 0.8 + Math.random() * 1.2, // ゆれる速さ
    }));
    marker.add(halo, disc, body, core, ring);
    marker.position.set(p.x, p.y, 0.5);
    scene.add(mesh, tail, marker);
    const s = {
      sourceId,
      color,
      mesh,
      tail,
      marker,
      halo,
      body,
      core,
      ring,
      heading: 0,
      pos: p.clone(),
      vel: new THREE.Vector3(),
      mv: new THREE.Vector3(), // バネの速度
      gliding: 0, // 指を離して滑っている間は、離した時刻
      target: p.clone(),
      pts: [],
      active: true,
      ended: 0,
      speed: 0,
      w: LINE_W,
      size: 1, // 奥行きによる大きさの倍率
      b: 1, // いまの線の明るさ(速さで変わる)
      tailLen: TAIL_MIN,
      resAcc: 0,
      swell: 1,
      lastBurst: 0,
      lineFrom: 0,
    };
    strokes.push(s);
    strokeTotal++;
    const now = performance.now();
    for (let j = 0; j < 160; j++) {
      // 置いた瞬間に、煙がふわっと湧く
      const a = Math.random() * Math.PI * 2,
        r = HEAD_R * Math.random(),
        v = 0.2 + Math.random() * 0.8;
      addResidue(
        p.x + Math.cos(a) * r,
        p.y + Math.sin(a) * r,
        Math.cos(a) * v,
        Math.sin(a) * v,
        now,
        sourceId,
        WHITE.clone().lerp(color, 0.3)
      );
    }
    spawnBurst(p.x, p.y, 0, 0, 40);
    return s;
  }
  function glideStroke(s) {
    if (!s.active || s.gliding) return;
    s.gliding = performance.now();
    s.target.addScaledVector(s.mv, GLIDE_REACH); // 行き先を少し先へずらし、バネのまま流す
  }
  function endStroke(s) {
    if (!s.active) return;
    s.active = false;
    s.gliding = 0;
    s.ended = performance.now();
    // 抜きをすぼめるので、終わりから LINE_CAP の範囲を作り直す。頭はすぐには消さず、尾と一緒にしぼませる
    const endC = s.pts.length ? s.pts[s.pts.length - 1].c : 0;
    let k = s.pts.length - 1;
    while (k > 0 && endC - s.pts[k].c < LINE_CAP) k--;
    s.lineFrom = Math.max(0, k);
  }
  function dropMarker(s) {
    if (!s.marker) return;
    scene.remove(s.marker);
    s.marker.children.forEach((m) => m.material.dispose());
    s.ring.geometry.dispose();
    s.marker = null;
  }
  function removeStroke(s) {
    endStroke(s);
    dropMarker(s);
    scene.remove(s.mesh, s.tail);
    s.mesh.geometry.dispose();
    s.mesh.material.dispose();
    s.tail.dispose();
    s.tail.material.dispose();
  }

  function updateStroke(s, dt, now) {
    if (s.gliding && (s.mv.length() < GLIDE_STOP || now - s.gliding > GLIDE_MAX)) endStroke(s);
    if (s.active) {
      const px = s.pos.x,
        py = s.pos.y;
      const steps = Math.ceil(dt / (1 / 120)), // フレームが重くてもバネが暴れないよう、細かく刻む
        h = dt / steps,
        k = SPRING_W * SPRING_W,
        c = 2 * SPRING_DAMP * SPRING_W;
      for (let i = 0; i < steps; i++) {
        s.mv.x += (k * (s.target.x - s.pos.x) - c * s.mv.x) * h;
        s.mv.y += (k * (s.target.y - s.pos.y) - c * s.mv.y) * h;
        s.pos.x += s.mv.x * h;
        s.pos.y += s.mv.y * h;
      }
      s.vel.set((s.pos.x - px) / dt, (s.pos.y - py) / dt, 0);
      const speed = s.vel.length();
      s.speed += (speed - s.speed) * Math.min(1, dt * 15);
      const fast = Math.min(1, s.speed / FAST),
        slow = 1 - fast;
      s.tailLen += (TAIL_MIN + (TAIL_MAX - TAIL_MIN) * Math.min(1, fast * 2) - s.tailLen) * Math.min(1, dt * 4); // 速いほど尾が伸びる

      const last = s.pts[s.pts.length - 1];
      const d = last ? Math.hypot(s.pos.x - last.x, s.pos.y - last.y) : Infinity;
      if (d > 0.025 && s.pts.length < MAX_STROKE_POINTS) {
        s.lineFrom = Math.min(s.lineFrom, Math.max(0, s.pts.length - 2));
        s.b += (0.25 + Math.pow(slow, 1.5) * 0.75 - s.b) * 0.25; // ゆっくり描いた所ほどくっきり、速い所はかすれる
        s.pts.push({
          x: s.pos.x,
          y: s.pos.y,
          w: s.w,
          b: s.b * (0.9 + Math.random() * 0.1),
          c: last ? last.c + d : 0,
        }); // c: 始まりからの距離
        if (last) {
          s.resAcc += d * SMOKE_PER_UNIT;
          const n = Math.floor(s.resAcc);
          s.resAcc -= n;
          spawnSmoke(s, last.x, last.y, s.pos.x, s.pos.y, n, slow, now);
        }
      }
      pushDust(s, speed, dt);
      if (s.speed > FAST && now - s.lastBurst > 160) {
        s.lastBurst = now;
        burst(s, speed);
      } // グオ
      emitTail(s, speed, dt);
      if (speed > 3 && Math.random() < dt * 8 * Math.min(1, speed / FAST + 0.2)) {
        // 尾の中を流れる小さな流星
        const a = Math.random() * Math.PI * 2,
          r = HEAD_R * (0.4 + Math.random() * 0.9);
        frags.push({
          sourceId: s.sourceId,
          x: s.pos.x + Math.cos(a) * r,
          y: s.pos.y + Math.sin(a) * r,
          vx: s.vel.x * 0.3,
          vy: s.vel.y * 0.3,
          age: 0,
          life: 0.3 + Math.random() * 0.4,
          land: false,
        });
      }
    } else if (s.swell > 0) {
      s.swell = Math.max(0, s.swell - dt * 1.6); // 離すと尾がすっと縮む
    }

    if (s.marker) {
      s.size = sizeAt(s.pos.y);
      s.marker.position.set(s.pos.x, s.pos.y, zAt(s.pos.y));
      s.marker.scale.setScalar(s.size);
      const flicker = 0.95 + Math.random() * 0.1; // 光がわずかにゆらぐ
      s.halo.scale.setScalar((HEAD_R * 4.5 + Math.min(1.2, s.speed * 0.04)) * flicker); // 速いほど外側の光が広がる(尾より張り出さない程度)
      s.body.scale.setScalar(HEAD_R * 3 * flicker);
      s.core.scale.setScalar(HEAD_R * 2 * (0.97 + Math.random() * 0.06));
      if (s.active && s.speed > 0.5) {
        // 半円を進む向きへ回す(角度の折り返しに注意して、なめらかに追いかける)
        let da = Math.atan2(s.vel.y, s.vel.x) - s.heading;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        s.heading += da * Math.min(1, dt * 10);
      }
      s.ring.rotation.z = s.heading;
      const rp = s.ring.geometry.attributes.position.array,
        rc = s.ring.geometry.attributes.color.array,
        tt = now * 0.001;
      s.ring.userData.seed.forEach((q, i) => {
        // 粒がふちに沿って少しゆれ、息をするようにふくらむ
        const a = q.a + 0.06 * Math.sin(tt * q.sp + q.ph),
          r = AVOID_R * (1 + q.r + 0.04 * Math.sin(tt * 2 + q.ph));
        rp[i * 3] = Math.cos(a) * r;
        rp[i * 3 + 1] = Math.sin(a) * r;
        rp[i * 3 + 2] = 0.05;
        const end = Math.PI * 0.56; // 半円の端(約100°)。60° あたりから、なだらかに消していく
        rc[i * 3] =
          rc[i * 3 + 1] =
          rc[i * 3 + 2] =
            smooth(Math.min(1, Math.max(0, (end - Math.abs(a)) / (Math.PI * 0.22))));
      });
      s.ring.geometry.attributes.position.needsUpdate = true;
      s.ring.geometry.attributes.color.needsUpdate = true;
      if (s.active && s.speed > 1) {
        // 半円の両端から、後ろへ流れる粒の筋をこぼす。置き去りになって薄れるので、尾の両側へ自然につながる
        const n = Math.min(6, Math.floor(s.speed * dt * 6 + Math.random()));
        for (const side of [-1, 1]) {
          for (let j = 0; j < n; j++) {
            const a = s.heading + side * (Math.PI * 0.5 + (Math.random() - 0.5) * 0.25);
            const r = AVOID_R * s.size * (1 + Math.random() * Math.random() * 0.15);
            spawnParticle(
              s.pos.x + Math.cos(a) * r,
              s.pos.y + Math.sin(a) * r,
              (Math.random() - 0.5) * 0.15,
              (Math.random() - 0.5) * 0.15,
              0.5 + Math.random() * 0.6,
              0
            );
          }
        }
      }
      s.marker.children.forEach((m) => {
        m.material.opacity = s.swell * lightAt(s.pos.y);
      });
      if (!s.active && s.swell === 0) dropMarker(s);
    }

    // 描いている間はその人の色、離したら灰色へ乾いていく(誰が描いたかは、描いている間だけわかる)
    const age = s.active ? 0 : Math.min(1, (now - s.ended) / DRY_TIME);
    s.mesh.material.color.copy(s.color).lerp(AGED, smooth(age));
    if (s.lineFrom < s.pts.length) buildLine(s);
    if (s.swell > 0 || s.tail.visible) buildTail(s);
  }

  // 残る「軌道」の線。変わった所(新しい点と、抜きのすぼまり)だけ作り直す
  function buildLine(s) {
    const pts = s.pts,
      n = pts.length;
    const pos = s.mesh.geometry.attributes.position.array;
    const col = s.mesh.geometry.attributes.color.array;
    for (let i = Math.max(0, s.lineFrom - 1); i < n; i++) {
      const { nx, ny } = normalAt(pts, i);
      const p0 = pts[i],
        endC = pts[n - 1].c;
      const roundCap = (x) => Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, x)) ** 2)); // 円の形にすぼめる
      const taper = roundCap(p0.c / LINE_CAP) * (s.active ? 1 : roundCap((endC - p0.c) / LINE_CAP)); // 入りと抜きをまるく
      const p = pts[i],
        w = p.w * taper,
        k = i * 6;
      pos[k] = p.x + nx * w;
      pos[k + 1] = p.y + ny * w;
      pos[k + 2] = 0;
      pos[k + 3] = p.x - nx * w;
      pos[k + 4] = p.y - ny * w;
      pos[k + 5] = 0;
      col[k] = col[k + 1] = col[k + 2] = col[k + 3] = col[k + 4] = col[k + 5] = p.b * LINE_B;
    }
    s.lineFrom = n;
    s.mesh.geometry.attributes.position.needsUpdate = true;
    s.mesh.geometry.attributes.color.needsUpdate = true;
    s.mesh.geometry.setDrawRange(0, Math.max(0, n - 1) * 6);
  }
  function normalAt(pts, i) {
    // 進行方向に垂直な向き
    const n = pts.length,
      a = pts[Math.max(0, i - 1)],
      b = pts[Math.min(n - 1, i + 1)];
    const nx = -(b.y - a.y),
      ny = b.x - a.x,
      len = Math.hypot(nx, ny) || 1;
    return { nx: nx / len, ny: ny / len };
  }

  // 光る尾(頭の残像)。頭から軌跡をさかのぼり、TAIL_STEP ごとに光の玉を置く。
  // 玉は頭の光の円と同じ太さから、尾の先へまっすぐ小さく薄くなる(逆三角形)。丸いので、曲がってもギザギザにならない
  function buildTail(s) {
    const pts = s.pts,
      n = pts.length;
    s.tail.visible = s.swell > 0 && n >= 1;
    if (!s.tail.visible) return;
    const max = s.tail.instanceMatrix.count;
    let count = 0,
      dist = 0,
      next = 0; // 次に玉を置く距離
    // 頭(今の位置)から古い点へさかのぼる
    let ax = s.pos.x,
      ay = s.pos.y;
    for (let i = n - 1; i >= -1 && count < max; i--) {
      const bx = i >= 0 ? pts[i].x : ax,
        by = i >= 0 ? pts[i].y : ay;
      const seg = Math.hypot(bx - ax, by - ay);
      while (next <= dist + seg && count < max) {
        const k = seg > 0 ? (next - dist) / seg : 0;
        const rest = 1 - next / s.tailLen; // 頭 = 1 → 尾の先 = 0
        if (rest <= 0) break;
        const py = ay + (by - ay) * k;
        const w = Math.max(0.03, s.swell * TAIL_W * rest * sizeAt(py));
        const bright = s.swell * Math.pow(rest, 1.3) * (0.85 + Math.random() * 0.15) * lightAt(py); // わずかなちらつき
        ps.set(ax + (bx - ax) * k, py, zAt(py));
        sc.set(w * 2.2, w * 2.2, 1);
        s.tail.setMatrixAt(count, m4.compose(ps, q4, sc));
        // 玉は重なるほど明るくなるので、重なる数(太さ / 間隔)で割って明るさをそろえる
        s.tail.setColorAt(count, tmpB.setScalar(Math.min(1, (bright * TAIL_GAIN * TAIL_STEP) / (2 * w))));
        count++;
        next += TAIL_STEP;
      }
      if (next >= s.tailLen || i < 0) break;
      dist += seg;
      ax = bx;
      ay = by;
    }
    s.tail.count = count;
    s.tail.instanceMatrix.needsUpdate = true;
    s.tail.instanceColor.needsUpdate = true;
  }

  // --- 3. 塵の尾(核からこぼれ、太陽風に流されて曲がる。消える) ---
  const P_MAX = 12000;
  const P_SIZE = 2.6; // 粒の大きさ(px)
  const P_RATE = 14; // 粒の出る量(大きいほど多い)
  const WIND_X = 0.25,
    WIND_Y = 0.45; // 太陽風。粒は少しずつこの向きへ流され、尾が曲がる
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(P_MAX * 3),
    pCol = new Float32Array(P_MAX * 3);
  const pVel = new Float32Array(P_MAX * 2),
    pAge = new Float32Array(P_MAX),
    pLife = new Float32Array(P_MAX),
    pTint = new Float32Array(P_MAX);
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const particles = new THREE.Points(
    pGeo,
    new THREE.PointsMaterial({
      size: P_SIZE * PR,
      sizeAttenuation: false,
      vertexColors: true,
      map: dotTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  particles.frustumCulled = false;
  particles.position.z = 0.2;
  scene.add(particles);
  let pNext = 0;
  function resetParticles() {
    pAge.fill(1);
    pLife.fill(0);
    for (let i = 0; i < P_MAX; i++) pPos[i * 3] = 9999;
  }
  resetParticles();

  function spawnParticle(x, y, vx, vy, life, tint) {
    const i = pNext;
    pNext = (pNext + 1) % P_MAX;
    pPos[i * 3] = x;
    pPos[i * 3 + 1] = y;
    pPos[i * 3 + 2] = zAt(y);
    pVel[i * 2] = vx;
    pVel[i * 2 + 1] = vy;
    pAge[i] = 0;
    pLife[i] = life;
    pTint[i] = tint;
  }
  function emitTail(s, speed, dt) {
    const count = Math.min(40, Math.floor(1 + speed * dt * P_RATE + Math.random())); // 止まっていても少しこぼれる。速いほど多い
    const sp = speed || 1,
      nx = -s.vel.y / sp,
      ny = s.vel.x / sp;
    const spread = HEAD_R + Math.min(1, speed / FAST) * 0.9;
    for (let j = 0; j < count; j++) {
      const side = (Math.random() - 0.5) * spread; // 進行方向の左右へ広がる
      spawnParticle(
        s.pos.x + (Math.random() - 0.5) * HEAD_R * 1.6,
        s.pos.y + (Math.random() - 0.5) * HEAD_R * 1.6,
        s.vel.x * 0.06 + nx * side + (Math.random() - 0.5) * 0.2,
        s.vel.y * 0.06 + ny * side + (Math.random() - 0.5) * 0.2,
        0.8 + Math.random() * 1.8,
        Math.random() < 0.3 ? 1 : 0
      );
    }
  }
  function spawnBurst(x, y, vx, vy, n) {
    // 全方向へ一気に飛ぶ粒
    for (let j = 0; j < n; j++) {
      const a = Math.random() * Math.PI * 2,
        r = 0.4 + Math.random() * 3.5,
        k = 0.4 * Math.random();
      spawnParticle(
        x,
        y,
        vx * k + Math.cos(a) * r,
        vy * k + Math.sin(a) * r,
        0.5 + Math.random() * 0.9,
        Math.random() < 0.5 ? 1 : 0
      );
    }
  }
  function updateParticles(dt) {
    const drag = Math.exp(-1.6 * dt);
    for (let i = 0; i < P_MAX; i++) {
      if (pAge[i] >= pLife[i]) continue;
      pAge[i] += dt;
      pVel[i * 2] = pVel[i * 2] * drag + WIND_X * dt;
      pVel[i * 2 + 1] = pVel[i * 2 + 1] * drag + WIND_Y * dt;
      pPos[i * 3] += pVel[i * 2] * dt;
      pPos[i * 3 + 1] += pVel[i * 2 + 1] * dt;
      pPos[i * 3 + 2] = zAt(pPos[i * 3 + 1]);
      const life = Math.max(0, 1 - pAge[i] / pLife[i]);
      tmpB.copy(pTint[i] ? LIME : WHITE).multiplyScalar(life * life * 0.85 * lightAt(pPos[i * 3 + 1])); // 加算合成なので、暗くするほど消える
      pCol[i * 3] = tmpB.r;
      pCol[i * 3 + 1] = tmpB.g;
      pCol[i * 3 + 2] = tmpB.b;
      if (life === 0) pPos[i * 3] = 9999;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.color.needsUpdate = true;
  }

  // --- 4. 煙の跡(参考: TouchDesigner の流体の映像) ---
  // 通った道から細かい粒が煙のように湧き、渦(カールノイズの流れ)に乗って広がってから止まり、そのまま残る。
  // 加算合成なので、粒が重なった濃い所ほど明るく、雲のような立体感が出る。大胆な太さはこの煙の広がりで出す
  const RES_MAX = 200000; // 上限(超えたら古い順に上書き)
  const RES_SETTLE = 4000; // 湧いてから止まって落ち着くまで(ms)
  const SMOKE_PER_UNIT = 260; // 1 進むごとに湧く粒の数(多いほど濃い煙)
  const SMOKE_SPREAD = 0.54; // 煙が湧く幅(半分)。ゆっくり描くほど広い
  const SMOKE_FLOW = 1.1; // 渦の強さ(大きいほど大きく渦を巻いて広がる)
  const RES_LIME = bgColor.clone().lerp(LIME, 0.45);
  const rGeo = new THREE.BufferGeometry();
  const rPos = new Float32Array(RES_MAX * 3),
    rCol = new Float32Array(RES_MAX * 3);
  rGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
  rGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  rGeo.setDrawRange(0, 0);
  const residue = new THREE.Points(
    rGeo,
    new THREE.PointsMaterial({
      size: 1.4 * PR,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  residue.name = 'residue';
  residue.frustumCulled = false;
  residue.position.z = 0;
  scene.add(residue);
  const resRecs = []; // 番号 i の粒(端末ごとに消すため記録する)
  let settling = []; // まだ動いている途中の粒
  let resNext = 0,
    resAll = false;
  // 書き換えた粒を 1024 個ずつの塊で記録し、変わった塊だけ GPU に送る(押しのけられた粒は番号がばらばらなので)
  const CHUNK_BITS = 10;
  const dirtyChunks = new Uint8Array((RES_MAX >> CHUNK_BITS) + 1);
  let anyDirty = false;

  function writeResidue(i, r, k) {
    // k: 0 = 湧いた直後(明るい) → 1 = 落ち着いた
    rPos[i * 3] = r.x;
    rPos[i * 3 + 1] = r.y;
    rPos[i * 3 + 2] = zAt(r.y);
    if (r.lime) tmpA.copy(LIME).lerp(RES_LIME, smooth(k));
    else tmpA.copy(r.tint).lerp(tmpB.setScalar(r.base), smooth(k));
    const light = lightAt(r.y);
    rCol[i * 3] = tmpA.r * light;
    rCol[i * 3 + 1] = tmpA.g * light;
    rCol[i * 3 + 2] = tmpA.b * light;
    dirtyChunks[i >> CHUNK_BITS] = 1;
    anyDirty = true;
  }
  // 渦の流れ。なめらかな「流れ関数」psi の回転(カール)なので、粒はぶつからずに渦を巻く
  function curl(x, y, t, out) {
    const a = 0.9,
      b = 1.7,
      c = 0.55;
    // psi = sin(a x + t) cos(a y - 0.7t) + 0.5 sin(b(x + y) + 1.3t) + 0.8 cos(c x - 0.4t) sin(c y + 0.5t)
    const dPdx =
      a * Math.cos(a * x + t) * Math.cos(a * y - 0.7 * t) +
      0.5 * b * Math.cos(b * (x + y) + 1.3 * t) -
      0.8 * c * Math.sin(c * x - 0.4 * t) * Math.sin(c * y + 0.5 * t);
    const dPdy =
      -a * Math.sin(a * x + t) * Math.sin(a * y - 0.7 * t) +
      0.5 * b * Math.cos(b * (x + y) + 1.3 * t) +
      0.8 * c * Math.cos(c * x - 0.4 * t) * Math.cos(c * y + 0.5 * t);
    out.x = dPdy;
    out.y = -dPdx;
  }
  const flow = { x: 0, y: 0 };

  function addResidue(x, y, vx, vy, now, sourceId, tint) {
    const r = {
      sourceId,
      i: resNext,
      born: now,
      wake: now,
      moving: true,
      x,
      y,
      vx,
      vy,
      tint,
      dead: false,
      lime: Math.random() < 0.06,
      base: 0.2 + Math.random() * 0.3,
    };
    const replaced = resRecs[r.i];
    if (replaced) replaced.dead = true; // まだ動いていても、上書きされたら止める
    resRecs[r.i] = r;
    resNext = (resNext + 1) % RES_MAX;
    settling.push(r);
    writeResidue(r.i, r, 0);
    rGeo.setDrawRange(0, resRecs.length);
  }
  // 筆跡に沿って煙を湧かせる。(x0, y0) → (x1, y1) の間に n 個
  function spawnSmoke(s, x0, y0, x1, y1, n, slow, now) {
    const dx = x1 - x0,
      dy = y1 - y0,
      len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len,
      ny = dx / len;
    const spread = SMOKE_SPREAD * (0.6 + slow * 0.7) * sizeAt((y0 + y1) / 2);
    const tint = WHITE.clone().lerp(s.color, 0.3);
    for (let j = 0; j < n; j++) {
      const k = Math.random();
      const side = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; // 中心ほど密に(-1..1)
      const out = side * (0.3 + Math.random() * 0.9); // 筆跡から外へ広がる速さ
      addResidue(
        x0 + dx * k + nx * side * spread,
        y0 + dy * k + ny * side * spread,
        nx * out + s.vel.x * 0.04 + (Math.random() - 0.5) * 0.3,
        ny * out + s.vel.y * 0.04 + (Math.random() - 0.5) * 0.3,
        now,
        s.sourceId,
        tint
      );
    }
  }
  function updateResidue(now, dt, t) {
    const drag = Math.exp(-1.3 * dt);
    let w = 0;
    for (let i = 0; i < settling.length; i++) {
      const r = settling[i];
      if (r.dead) {
        r.moving = false;
        continue;
      }
      const k = Math.min(1, (now - r.born) / RES_SETTLE); // 色: 湧いた直後は明るく、落ち着いていく
      const move = 1 - Math.min(1, (now - r.wake) / RES_SETTLE); // 動き: 時間とともに弱まり、止まって残る
      curl(r.x * 0.8, r.y * 0.8, t * 0.25, flow);
      r.vx = r.vx * drag + flow.x * SMOKE_FLOW * move * dt;
      r.vy = r.vy * drag + flow.y * SMOKE_FLOW * move * dt;
      r.x += r.vx * move * dt;
      r.y += r.vy * move * dt;
      writeResidue(r.i, r, k);
      if (move > 0 || k < 1) settling[w++] = r;
      else r.moving = false;
    }
    settling.length = w;
    if (!anyDirty && !resAll) return;
    for (const attr of [rGeo.attributes.position, rGeo.attributes.color]) {
      attr.clearUpdateRanges();
      if (!resAll) {
        for (let c = 0; c < dirtyChunks.length; c++) {
          if (!dirtyChunks[c]) continue;
          let e = c;
          while (e + 1 < dirtyChunks.length && dirtyChunks[e + 1]) e++; // 続いている塊はまとめて送る
          attr.addUpdateRange((c << CHUNK_BITS) * 3, ((e - c + 1) << CHUNK_BITS) * 3);
          c = e;
        }
      }
      attr.needsUpdate = true;
    }
    dirtyChunks.fill(0);
    anyDirty = false;
    resAll = false;
  }

  // --- 煙をよける(参考: 触れた所の粒が逃げて丸い穴があく映像) ---
  // 彗星の頭のまわり AVOID_R の中にある粒(自分のも他の人のも)を、ふちまで押しのける。
  // 押しのけられた粒はふちに溜まり、頭の動きに少し引きずられて流れ、また止まって残る。みんなの跡をみんなで彫り直す
  const AVOID_R = 0.675; // くり抜く穴の半径(光の玉より大きく、まわりに粒の輪ができる)
  const RING_N = 160; // 頭がいつも持っている輪の粒の数
  const AVOID_GRACE = 600; // 湧いてからこの時間(ms)は押さない(自分の煙が湧いた瞬間に飛ばないように)
  const GRID = 0.6; // 近くの粒をすばやく探すためのマス目の大きさ
  let gridW = 0,
    gridH = 0,
    gridStart = new Int32Array(1),
    gridItems = new Int32Array(RES_MAX),
    gridCell = new Int32Array(RES_MAX);
  let gridBuilt = false;
  function buildGrid() {
    const n = resRecs.length;
    gridW = Math.ceil(worldW / GRID) + 2;
    gridH = Math.ceil(WORLD_H / GRID) + 2;
    const cells = gridW * gridH;
    if (gridStart.length < cells + 1) gridStart = new Int32Array(cells + 1);
    gridStart.fill(0, 0, cells + 1);
    for (let i = 0; i < n; i++) {
      const cx = Math.min(gridW - 1, Math.max(0, Math.floor((rPos[i * 3] + worldW / 2) / GRID) + 1));
      const cy = Math.min(gridH - 1, Math.max(0, Math.floor((rPos[i * 3 + 1] + WORLD_H / 2) / GRID) + 1));
      const c = cy * gridW + cx;
      gridCell[i] = c;
      gridStart[c + 1]++;
    }
    for (let c = 0; c < cells; c++) gridStart[c + 1] += gridStart[c];
    const fill = gridStart.slice(0, cells);
    for (let i = 0; i < n; i++) gridItems[fill[gridCell[i]]++] = i;
    gridBuilt = true;
  }
  function avoidHead(s, now) {
    if (!gridBuilt) buildGrid();
    let pushed = 0;
    const hx = s.pos.x,
      hy = s.pos.y,
      R = AVOID_R * s.size,
      R2 = R * R;
    const cx0 = Math.max(0, Math.floor((hx - R + worldW / 2) / GRID) + 1),
      cx1 = Math.min(gridW - 1, Math.floor((hx + R + worldW / 2) / GRID) + 1);
    const cy0 = Math.max(0, Math.floor((hy - R + WORLD_H / 2) / GRID) + 1),
      cy1 = Math.min(gridH - 1, Math.floor((hy + R + WORLD_H / 2) / GRID) + 1);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * gridW + cx;
        for (let j = gridStart[c]; j < gridStart[c + 1]; j++) {
          const r = resRecs[gridItems[j]];
          if (!r || r.dead || now - r.born < AVOID_GRACE) continue;
          const dx = r.x - hx,
            dy = r.y - hy,
            d2 = dx * dx + dy * dy;
          if (d2 >= R2) continue;
          const d = Math.sqrt(d2) || 1e-4,
            ux = dx / d,
            uy = dy / d;
          const edge = R * (1 + Math.random() * 0.12); // いったんふちに集まる(動いている間は丸い穴が見える)
          r.x = hx + ux * edge;
          r.y = hy + uy * edge;
          // 逃げる速さをばらばらにして、ふちから外へ散らばらせる(丸の形のまま残らないように)
          const out = 0.3 + Math.random() * Math.random() * 2.2;
          const sideways = (Math.random() - 0.5) * 0.8; // ふちに沿った向きにも少しずらす
          r.vx = ux * out - uy * sideways + s.vel.x * 0.12; // + 頭の動きに少し引きずられる
          r.vy = uy * out + ux * sideways + s.vel.y * 0.12;
          r.wake = now; // 渦にしっかり乗って流れてから止まる(丸い跡が煙に溶ける)
          writeResidue(r.i, r, Math.min(1, (now - r.born) / RES_SETTLE));
          if (!r.moving) {
            r.moving = true;
            settling.push(r);
          }
          pushed++;
        }
      }
    }
    return pushed; // 押しのけた粒の数(ザラザラ音の大きさに使う)
  }

  // --- 5. 分裂(グオ): 破片が飛び、小さな尾を引いて、止まった場所にライムの欠片が残る ---
  const DROP_MAX = 4000;
  const drops = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial(), DROP_MAX);
  drops.name = 'drops';
  drops.setColorAt(0, LIME); // 色の属性を最初から用意しておく(後から作るとシェーダーに反映されないため)
  drops.count = 0;
  drops.frustumCulled = false;
  scene.add(drops);
  const dropRecs = []; // インスタンス番号 i の欠片(端末ごとに消すため記録する)
  const frags = []; // 飛んでいる途中の破片
  let dropNext = 0;
  const m4 = new THREE.Matrix4(),
    q4 = new THREE.Quaternion(),
    sc = new THREE.Vector3(),
    ps = new THREE.Vector3();

  function setDrop(i, d) {
    const k = sizeAt(d.y);
    ps.set(d.x, d.y, zAt(d.y));
    sc.set(d.w * k, d.h * k, 1);
    drops.setMatrixAt(i, m4.compose(ps, q4, sc));
    drops.setColorAt(i, tmpC.copy(d.lime ? LIME : WHITE).multiplyScalar(lightAt(d.y)));
  }
  function burst(s, speed) {
    soundTick(s.pos.y / WORLD_H + 0.5);
    const dx = s.vel.x / speed,
      dy = s.vel.y / speed;
    const n = 3 + Math.floor(Math.random() * 4);
    for (let j = 0; j < n; j++) {
      const a = (Math.random() - 0.5) * 1.4; // 進行方向から少し広がる
      const v = speed * (0.25 + Math.random() * 0.35);
      const ex = dx * Math.cos(a) - dy * Math.sin(a),
        ey = dx * Math.sin(a) + dy * Math.cos(a);
      frags.push({
        sourceId: s.sourceId,
        x: s.pos.x,
        y: s.pos.y,
        vx: ex * v,
        vy: ey * v,
        age: 0,
        life: 0.4 + Math.random() * 0.6,
      });
    }
    spawnBurst(s.pos.x, s.pos.y, s.vel.x, s.vel.y, 90);
  }
  function landDrop(f) {
    // development の縦長バーのような、小さな欠片
    const tall = Math.random() < 0.7;
    const d = {
      sourceId: f.sourceId,
      x: f.x,
      y: f.y,
      lime: Math.random() < 0.75,
      w: tall ? 0.012 + Math.random() * 0.025 : 0.03 + Math.random() * 0.04,
      h: tall ? 0.06 + Math.random() * 0.24 : 0.03 + Math.random() * 0.04,
    };
    dropRecs[dropNext] = d;
    setDrop(dropNext, d);
    dropNext = (dropNext + 1) % DROP_MAX;
    drops.count = dropRecs.length;
    drops.instanceMatrix.needsUpdate = true;
    drops.instanceColor.needsUpdate = true;
  }
  function updateFragments(dt) {
    const drag = Math.exp(-3 * dt);
    for (let i = frags.length - 1; i >= 0; i--) {
      const f = frags[i];
      f.vx *= drag;
      f.vy *= drag;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.age += dt;
      for (let j = 0; j < 3; j++) {
        // 破片の小さな尾
        spawnParticle(
          f.x,
          f.y,
          (Math.random() - 0.5) * 0.3,
          (Math.random() - 0.5) * 0.3,
          0.4 + Math.random() * 0.6,
          Math.random() < 0.6 ? 1 : 0
        );
      }
      if (f.age >= f.life) {
        if (f.land !== false) landDrop(f);
        frags.splice(i, 1);
      }
    }
  }

  // --- 背景の星(全員で共有する。彗星が近くを通ると押し流され、光る) ---
  const D_N = 3500;
  const dGeo = new THREE.BufferGeometry();
  const dPos = new Float32Array(D_N * 3),
    dCol = new Float32Array(D_N * 3);
  const dVel = new Float32Array(D_N * 2),
    dEnergy = new Float32Array(D_N),
    dTouched = new Float32Array(D_N);
  const dBase = new Float32Array(D_N),
    dPhase = new Float32Array(D_N);
  dGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
  dGeo.setAttribute('color', new THREE.BufferAttribute(dCol, 3));
  const dust = new THREE.Points(
    dGeo,
    new THREE.PointsMaterial({
      size: 1.8 * PR,
      sizeAttenuation: false,
      vertexColors: true,
    })
  );
  dust.frustumCulled = false;
  scene.add(dust);

  function scatterDust() {
    for (let i = 0; i < D_N; i++) {
      dPos[i * 3] = (Math.random() - 0.5) * worldW;
      dPos[i * 3 + 1] = (Math.random() - 0.5) * WORLD_H;
      dPos[i * 3 + 2] = -6; // 地形・描いたものより奥
      dVel[i * 2] = dVel[i * 2 + 1] = 0;
      dEnergy[i] = dTouched[i] = 0;
      const r = Math.random();
      dBase[i] = 0.04 + r * r * r * 0.5; // ほとんどはごく暗く、たまに明るい星
      dPhase[i] = Math.random() * 100;
    }
  }
  scatterDust();

  function pushDust(s, speed, dt) {
    if (speed < 0.5) return;
    const R = 0.4 + Math.min(1, speed / FAST) * 0.8,
      R2 = R * R; // 速いほど広く押し流す
    for (let i = 0; i < D_N; i++) {
      const dx = dPos[i * 3] - s.pos.x,
        dy = dPos[i * 3 + 1] - s.pos.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > R2) continue;
      const d = Math.sqrt(d2) || 1e-4;
      let f = 1 - d / R;
      f *= f;
      const k = Math.min(1, dt * 10) * f;
      // 彗星の動きに引きずられる + 外へ押しのけられる
      dVel[i * 2] += (s.vel.x * 0.5 - dVel[i * 2]) * k + (dx / d) * speed * f * dt;
      dVel[i * 2 + 1] += (s.vel.y * 0.5 - dVel[i * 2 + 1]) * k + (dy / d) * speed * f * dt;
      dEnergy[i] = Math.max(dEnergy[i], f);
      dTouched[i] = Math.min(1, dTouched[i] + f * 0.5);
    }
  }
  function updateDust(dt, t) {
    const drag = Math.exp(-2.5 * dt),
      fade = Math.exp(-1.5 * dt);
    for (let i = 0; i < D_N; i++) {
      dVel[i * 2] *= drag;
      dVel[i * 2 + 1] *= drag;
      dPos[i * 3] += dVel[i * 2] * dt;
      dPos[i * 3 + 1] += dVel[i * 2 + 1] * dt;
      dEnergy[i] *= fade;
      const twinkle = 0.7 + 0.3 * Math.sin(t * (1 + (dPhase[i] % 2)) + dPhase[i]); // またたき
      // 一度触れた星は明るいまま残る(影響の跡)。触れた直後はライムに光る
      tmpA
        .setScalar(dBase[i] * twinkle)
        .lerp(AGED, dTouched[i] * 0.6)
        .lerp(LIME, dEnergy[i]);
      dCol[i * 3] = tmpA.r;
      dCol[i * 3 + 1] = tmpA.g;
      dCol[i * 3 + 2] = tmpA.b;
    }
    dGeo.attributes.position.needsUpdate = true;
    dGeo.attributes.color.needsUpdate = true;
  }

  // ある端末の線・塵の跡・欠片だけを消す。残りは詰め直す
  function clearDrawing(sourceId) {
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokes[i].sourceId !== sourceId) continue;
      removeStroke(strokes[i]);
      strokes.splice(i, 1);
    }
    active.delete(sourceId);
    for (let i = frags.length - 1; i >= 0; i--) if (frags[i].sourceId === sourceId) frags.splice(i, 1);

    const now = performance.now();
    const keptRes = resRecs.filter((r) => r.sourceId !== sourceId);
    settling = settling.filter((r) => r.sourceId !== sourceId && !r.dead);
    resRecs.length = 0;
    keptRes.forEach((r, i) => {
      r.i = i;
      resRecs[i] = r;
      writeResidue(i, r, Math.min(1, (now - r.born) / RES_SETTLE));
    });
    resNext = resRecs.length % RES_MAX;
    rGeo.setDrawRange(0, resRecs.length);
    resAll = true; // 詰め直したので全部送る

    const keptDrops = dropRecs.filter((d) => d.sourceId !== sourceId);
    dropRecs.length = 0;
    keptDrops.forEach((d, i) => {
      dropRecs[i] = d;
      setDrop(i, d);
    });
    dropNext = dropRecs.length % DROP_MAX;
    drops.count = dropRecs.length;
    drops.instanceMatrix.needsUpdate = true;
    drops.instanceColor.needsUpdate = true;

    if (!strokes.length) {
      scatterDust();
      resetParticles();
    } // 誰の線も残っていなければ、星と粒も元に戻す
  }

  // =====================================================================
  // Voice: 口から出る息(参考: Messa di Voce の Fluid と Pitchpaint)
  //   口      : その人の彗星の頭。描いていなければ最後に描いた場所。まだ描いていなければ、その人の色で決まる地平線上の位置
  //   息      : 声を出している間、口から光る気体がビュンと噴き出し、減速しながら煙のように広がって消える
  //   大きさ  : 大きい声ほど速く、太く、たくさん出る
  //   高さ    : 音程が上がると流れが左回り、下がると右回りに巻く(Pitchpaint)。高い声ほど細く、軽く昇る
  //   波形    : 噴き出す流れのふちが、その人の声の波形の形に揺れる(口の近くほどはっきり、遠くで溶ける)
  //   はっきりさ: 歌う声はなめらかな流れ(層流)、ささやき・息の音は乱れて渦を巻く(乱流)
  //   明るさ  : 鋭い声ほど明るい。口の近くは白く熱く、広がるほどその人の色になる
  // =====================================================================
  const G_MAX = 8000; // 画面上の気体の粒の上限(超えたら古い粒から上書き)
  const G_RATE = 420; // 1秒あたりに出る粒の数(いちばん大きい声のとき)
  const G_LIFE = 2.6; // 粒の寿命(秒)
  const G_SIZE = 0.22; // 出た直後の粒の大きさ(ワールド単位)
  const G_GROW = 2.2; // 広がる速さ(1秒でこの倍率ぶん大きくなる)
  const G_GLOW = 0.55; // 明るさ
  const V_SHOOT = 7; // 口から飛び出す速さ(大きい声ほど速い)。ビュンと出て、すぐにふわっと減速する
  const V_BRAKE = 4; // 飛び出したあとの減速の強さ(大きいほど早く止まって漂う)
  const V_WIDTH = 0.45; // 流れの太さ(いちばん大きい声のとき)
  const V_SWIRL = 1.6; // 乱れの強さ(息の音ほど強い)
  const V_CURL = 24; // 音程の変化で流れが巻く強さ(1オクターブ ≈ 1回転)
  const V_RISE = 0.5; // 浮力(暖かい息のように、ゆっくり昇る)
  const V_HOME_Y = -1.0; // まだ描いていない人の口の高さ(地形の尾根の少し上)
  const WAVE_N = 32;
  const singers = new Map(); // 端末ごとの声の状態
  const lastSpot = new Map(); // 端末ごとの、最後に描いた位置

  // 粒の状態
  const gx = new Float32Array(G_MAX),
    gy = new Float32Array(G_MAX),
    gvx = new Float32Array(G_MAX),
    gvy = new Float32Array(G_MAX),
    gAge = new Float32Array(G_MAX).fill(1),
    gLife = new Float32Array(G_MAX), // 0 = 空き
    gSize = new Float32Array(G_MAX),
    gTurn = new Float32Array(G_MAX),
    gSwirl = new Float32Array(G_MAX),
    gRise = new Float32Array(G_MAX),
    gR = new Float32Array(G_MAX),
    gG = new Float32Array(G_MAX),
    gB = new Float32Array(G_MAX),
    gHeat = new Float32Array(G_MAX);
  let gNext = 0;

  // 描画: やわらかい光の粒を加算で重ねると、濃い所ほど明るい気体に見える。粒は年を取るほど大きく、薄くなる
  const gasGeo = new THREE.BufferGeometry();
  const gasPos = new Float32Array(G_MAX * 3),
    gasCol = new Float32Array(G_MAX * 3),
    gasSize = new Float32Array(G_MAX);
  gasGeo.setAttribute('position', new THREE.BufferAttribute(gasPos, 3));
  gasGeo.setAttribute('color', new THREE.BufferAttribute(gasCol, 3));
  gasGeo.setAttribute('size', new THREE.BufferAttribute(gasSize, 1));
  gasGeo.setDrawRange(0, 0);
  const gasMat = new THREE.ShaderMaterial({
    uniforms: { pxPerUnit: { value: 1 } },
    vertexShader: `
      attribute float size;
      attribute vec3 color;
      uniform float pxPerUnit;
      varying vec3 vColor;
      void main() {
        vColor = color;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = min(size * pxPerUnit, 160.0);
      }`,
    fragmentShader: `
      varying vec3 vColor;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = exp(-d * d * 4.0) * (1.0 - smoothstep(0.85, 1.0, d)); // 中心から外へなだらかに消える
        gl_FragColor = vec4(vColor * a, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const gas = new THREE.Points(gasGeo, gasMat);
  gas.name = 'voice';
  gas.frustumCulled = false;
  gas.position.z = 0;
  scene.add(gas);

  function singerFor(sourceId, hue) {
    let v = singers.get(sourceId);
    if (!v) {
      const color = typeof hue === 'number' ? new THREE.Color().setHSL(hue, 0.9, 0.6) : LIME.clone();
      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glowTex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })
      );
      glow.name = 'voice-mouth';
      scene.add(glow);
      v = {
        hue: typeof hue === 'number' ? hue : 0.24,
        volume: 0,
        pitch: 0.5,
        clarity: 0,
        brightness: 0.4,
        wave: new Float32Array(WAVE_N),
        lastPitch: null,
        heading: Math.PI / 2, // 息を出す向き(上)
        turn: 0, // 向きが変わる速さ(粒にも引き継ぐ)
        acc: 0,
        phase: 0, // 波形を読む位置(高い声ほど速く進む)
        color: new THREE.Color(),
        glow,
        mouth: new THREE.Vector3(),
      };
      singers.set(sourceId, v);
    }
    return v;
  }
  function removeSinger(sourceId) {
    const v = singers.get(sourceId);
    if (!v) return;
    scene.remove(v.glow);
    v.glow.material.dispose();
    singers.delete(sourceId);
  }

  function hearVoice(sourceId, d) {
    const v = singerFor(sourceId, d.hue);
    v.volume = Math.max(v.volume, d.volume);
    if (!Array.isArray(d.wave)) return; // 大きさだけの入力(古いスマホ・負荷テスト)
    v.clarity = d.clarity ?? 0;
    v.brightness = d.brightness ?? 0.4;
    for (let i = 0; i < WAVE_N; i++) v.wave[i] = d.wave[i];
    if (v.clarity > 0.5 && typeof d.pitch === 'number') {
      // Pitchpaint: 上がる音程 → 左回り、下がる音程 → 右回り。オクターブを取り違えた跳びは無視する
      if (v.lastPitch !== null) {
        const dp = d.pitch - v.lastPitch;
        if (Math.abs(dp) < 0.15) {
          v.heading += dp * V_CURL;
          v.turn += dp * V_CURL * 4;
        }
      }
      v.lastPitch = d.pitch;
      v.pitch = d.pitch;
    } else v.lastPitch = null;
  }

  function mouthOf(sourceId, v) {
    const s = active.get(sourceId);
    if (s) return v.mouth.copy(s.pos);
    const spot = lastSpot.get(sourceId);
    if (spot) return v.mouth.copy(spot);
    return v.mouth.set((v.hue - 0.5) * worldW * 0.85, V_HOME_Y, 0);
  }

  function waveAt(v, u) {
    const w = (((u % 1) + 1) % 1) * WAVE_N;
    const i0 = Math.floor(w) % WAVE_N,
      i1 = (i0 + 1) % WAVE_N;
    return v.wave[i0] + (v.wave[i1] - v.wave[i0]) * (w - Math.floor(w));
  }

  function emitGas(v, dt) {
    const cos = Math.cos(v.heading),
      sin = Math.sin(v.heading);
    const width = (0.08 + v.volume * V_WIDTH) * (1.2 - v.pitch * 0.6);
    const scatter = (1 - v.clarity) * 0.5; // 息の音ほど、ばらばらの向きに散る
    v.color.setHSL(v.hue, 0.6 + v.clarity * 0.4, 0.45 + v.brightness * 0.25);
    v.acc += dt * G_RATE * (0.15 + v.volume * 0.85);
    while (v.acc >= 1) {
      v.acc -= 1;
      const i = gNext;
      gNext = (gNext + 1) % G_MAX;
      // 流れのふち: 波形を読み進め、その値だけ横にずらして出す。流れ全体が声の波形の形に揺れる
      v.phase += 0.012 + v.pitch * 0.05;
      const side = (waveAt(v, v.phase) * 0.8 + (Math.random() - 0.5) * 0.6) * width;
      const a = (Math.random() - 0.5) * (0.15 + scatter);
      const speed = V_SHOOT * (0.5 + v.volume) * (0.75 + Math.random() * 0.5);
      gx[i] = v.mouth.x - sin * side;
      gy[i] = v.mouth.y + cos * side;
      gvx[i] = (cos * Math.cos(a) - sin * Math.sin(a)) * speed;
      gvy[i] = (sin * Math.cos(a) + cos * Math.sin(a)) * speed;
      gAge[i] = 0;
      gLife[i] = G_LIFE * (0.6 + Math.random() * 0.6) * (0.7 + v.volume * 0.5);
      gSize[i] = G_SIZE * (0.6 + Math.random() * 0.8) * (0.7 + v.volume * 0.8) * sizeAt(v.mouth.y);
      gTurn[i] = v.turn;
      gSwirl[i] = 0.25 + (1 - v.clarity) * V_SWIRL;
      gRise[i] = V_RISE * (0.4 + v.pitch);
      gR[i] = v.color.r;
      gG[i] = v.color.g;
      gB[i] = v.color.b;
      gHeat[i] = 0.4 + v.brightness * 0.6; // 口の近くの白さ
    }
  }

  function updateVoice(dt, t) {
    voiceTarget = 0;
    for (const [id, v] of singers) {
      voiceTarget += v.volume;
      mouthOf(id, v);
      if (v.volume > 0.04) emitGas(v, dt);
      else v.acc = 0;
      // 口の光: 声の大きさでふくらむ
      v.glow.position.set(v.mouth.x, v.mouth.y, zAt(v.mouth.y));
      v.glow.scale.setScalar((0.3 + v.volume * 2.2) * sizeAt(v.mouth.y));
      v.glow.material.opacity = Math.min(1, v.volume * 1.8) * lightAt(v.mouth.y);
      // 向きはゆっくり上へ戻り、巻く勢いは落ち着く
      const back = Math.atan2(Math.sin(Math.PI / 2 - v.heading), Math.cos(Math.PI / 2 - v.heading));
      v.heading += back * Math.min(1, dt * 0.35);
      v.turn *= Math.exp(-2 * dt);
      v.volume *= Math.pow(0.15, dt); // 入力が止まったら自然に静まる
      if (v.volume < 0.001) v.volume = 0;
    }
    voiceTarget = Math.min(1, voiceTarget);
    voiceLevel += (voiceTarget - voiceLevel) * Math.min(1, dt * 10);

    // 動き: ビュンと出て減速 → 渦に乗って広がり、ゆっくり昇って消える
    gasMat.uniforms.pxPerUnit.value = (innerHeight * PR) / WORLD_H;
    let n = 0;
    for (let i = 0; i < G_MAX; i++) {
      if (gLife[i] === 0) continue;
      const age = (gAge[i] += dt);
      const k = age / gLife[i];
      if (k >= 1) {
        gLife[i] = 0;
        continue;
      }
      const drag = Math.exp(-(0.9 + V_BRAKE * Math.exp(-age * 3)) * dt); // 出た直後だけ強くブレーキ
      const c = Math.cos(gTurn[i] * dt),
        s = Math.sin(gTurn[i] * dt);
      const vx = gvx[i] * c - gvy[i] * s;
      gvy[i] = (gvx[i] * s + gvy[i] * c) * drag + gRise[i] * dt;
      gvx[i] = vx * drag;
      gTurn[i] *= Math.exp(-0.8 * dt);
      // 乱れ: 口の近くはなめらか、遠くへ行くほど渦に乗る
      curl(gx[i] * 0.9, gy[i] * 0.9, t * 0.6, flow);
      const swirl = gSwirl[i] * Math.min(1, age * 1.5);
      gx[i] += (gvx[i] + flow.x * swirl) * dt;
      gy[i] += (gvy[i] + flow.y * swirl) * dt;

      const grow = 1 + age * G_GROW;
      const fade = smooth(Math.min(1, age / 0.08)) * Math.pow(1 - k, 1.6) / Math.sqrt(grow); // 広がるほど薄い
      const heat = gHeat[i] * Math.exp(-age * 5); // 出た直後は白く熱い
      const b = G_GLOW * fade * lightAt(gy[i]);
      gasPos[n * 3] = gx[i];
      gasPos[n * 3 + 1] = gy[i];
      gasPos[n * 3 + 2] = zAt(gy[i]);
      gasCol[n * 3] = (gR[i] + (1 - gR[i]) * heat) * b;
      gasCol[n * 3 + 1] = (gG[i] + (1 - gG[i]) * heat) * b;
      gasCol[n * 3 + 2] = (gB[i] + (1 - gB[i]) * heat) * b;
      gasSize[n] = gSize[i] * grow;
      n++;
    }
    gasGeo.setDrawRange(0, n);
    gasGeo.attributes.position.needsUpdate = true;
    gasGeo.attributes.color.needsUpdate = true;
    gasGeo.attributes.size.needsUpdate = true;
  }

  // ---------- Shake: ライムのグリッチバー + 画面の揺れ ----------
  const bars = [];
  const barGeo = new THREE.PlaneGeometry(1, 1);
  let shakeEnergy = 0;

  function glitch(strength) {
    const n = 2 + Math.round(strength * 6);
    for (let i = 0; i < n; i++) {
      const lime = Math.random() < 0.7;
      const mat = new THREE.MeshBasicMaterial({
        color: lime ? LIME : WHITE,
        transparent: true,
        opacity: lime ? 0.9 : 0.5,
      });
      const bar = new THREE.Mesh(barGeo, mat);
      bar.name = 'glitch';
      const tall = Math.random() < 0.7; // 縦長が多め、たまに横長
      bar.scale.set(
        tall ? 0.05 + Math.random() * 0.5 : 1 + Math.random() * 3,
        tall ? 0.6 + Math.random() * WORLD_H * 0.5 : 0.04 + Math.random() * 0.08,
        1
      );
      bar.position.set((Math.random() - 0.5) * worldW, (Math.random() - 0.5) * WORLD_H, -0.5);
      bar.userData = {
        born: performance.now(),
        life: 150 + Math.random() * 350 + strength * 200,
      };
      scene.add(bar);
      bars.push(bar);
    }
    shakeEnergy = Math.max(shakeEnergy, strength);
    onShake?.(strength); // 共有画面は HUD のブロックもずらす
  }

  // ---------- Sound (Tone.js) ----------
  // ブラウザは操作があるまで音を出せないので、最初のクリックで開始する
  // 描く音(彗星): 音程のある音は使わず、効果音・打楽器として鳴らす
  //   描いている間: 空気を切る「シュー」(ノイズ)。速いほど大きく高い。画面の左右の位置で音も左右に動く
  //   ブォッ      : 低い空気のかたまり(ノイズ)。速いほど大きく、明るく
  //   シュワッ    : 高い帯域のノイズ。速いときだけ弾ける
  //   破片が飛ぶ  : 短い「ツッ」(やわらかいノイズの打音)
  //   煙を押しのける: やわらかい空気の音。押しのけた粒が多いほど大きい
  let audio = null; // 開始前は null。null の間は音を鳴らさない
  let lastTickSound = 0;

  async function startAudio() {
    if (audio) return;
    await Tone.start();
    const limiter = new Tone.Limiter(-3).toDestination();
    // シュー: ピンクノイズ → 帯域フィルター → 左右 → 音量
    const whooshGain = new Tone.Gain(0).connect(limiter);
    const whooshPan = new Tone.Panner(0).connect(whooshGain);
    const whooshFilter = new Tone.Filter({
      type: 'bandpass',
      frequency: 400,
      Q: 1.4,
    }).connect(whooshPan);
    new Tone.Noise('pink').connect(whooshFilter).start();

    // ブォッ: 低めのノイズを帯域フィルターで切り出す(音程なし)
    const gwoonGain = new Tone.Gain(0).connect(limiter);
    const gwoonPan = new Tone.Panner(0).connect(gwoonGain);
    const gwoonFilter = new Tone.Filter({ type: 'bandpass', frequency: 200, Q: 1.2 }).connect(gwoonPan);
    new Tone.Noise('brown').connect(gwoonFilter).start();
    // 打音: 破片の「ツッ」
    const tickFilter = new Tone.Filter({ type: 'bandpass', frequency: 3000, Q: 0.8 }).connect(limiter);
    const tick = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.002, decay: 0.06, sustain: 0 },
    }).connect(tickFilter);
    tick.volume.value = -20;
    // シュワッ: 高い帯域だけのノイズ。速いときだけ明るく弾ける
    const fizzGain = new Tone.Gain(0).connect(gwoonPan);
    const fizzFilter = new Tone.Filter({ type: 'highpass', frequency: 5000, Q: 0.7 }).connect(fizzGain);
    new Tone.Noise('white').connect(fizzFilter).start();

    // 煙を押しのける音: やわらかいピンクノイズ(高い音は削る)
    const grainGain = new Tone.Gain(0).connect(limiter);
    const grainFilter = new Tone.Filter({
      type: 'lowpass',
      frequency: 1500,
      Q: 0.5,
    }).connect(grainGain);
    new Tone.Noise('pink').connect(grainFilter).start();

    // 振る: 低い「ブーン」。振りの強さに音量とフィルターを連動させる
    const filter = new Tone.Filter(200, 'lowpass').connect(limiter);
    const drone = new Tone.Gain(0).connect(filter);
    const osc = new Tone.Oscillator('A1', 'sawtooth').connect(drone);
    osc.start();
    audio = {
      whooshGain,
      whooshPan,
      whooshFilter,
      tick,
      tickFilter,
      gwoonGain,
      gwoonPan,
      gwoonFilter,
      fizzGain,
      fizzFilter,
      grainGain,
      grainFilter,
      drone,
      filter,
    };
  }

  function soundTick(y) {
    if (!audio) return;
    const now = performance.now();
    if (now - lastTickSound < 120) return;
    lastTickSound = now;
    audio.tickFilter.frequency.value = 2000 + y * 3000; // 高い位置ほど明るい(音程ではなく音色)
    audio.tick.triggerAttackRelease(0.06);
  }
  // 毎フレーム: シューとザラザラの大きさを、今の描き方に合わせる
  function updateSound(pushed) {
    if (!audio) return;
    let fast = 0,
      panSum = 0,
      wSum = 0;
    for (const s of strokes) {
      if (!s.active) continue;
      const k = Math.min(1, s.speed / FAST);
      fast = Math.max(fast, k);
      panSum += (s.pos.x / (worldW / 2)) * (k + 0.01);
      wSum += k + 0.01;
    }
    audio.whooshGain.gain.rampTo(Math.min(0.35, Math.pow(fast, 0.8) * 0.35), 0.08);
    audio.whooshFilter.frequency.rampTo(300 + fast * 2600, 0.08);
    const pan = wSum ? Math.max(-1, Math.min(1, panSum / wSum)) : 0;
    audio.whooshPan.pan.rampTo(pan, 0.1);
    // グオン: 速さに合わせて、音量・明るさ・音程が上がる(ゆっくり追いかけて、うなるように)
    audio.gwoonGain.gain.rampTo(Math.min(0.5, Math.pow(fast, 0.7) * 0.5), 0.1);
    audio.gwoonFilter.frequency.rampTo(150 + fast * 900, 0.12);
    audio.fizzGain.gain.rampTo(Math.pow(fast, 1.5) * 0.12, 0.08);
    audio.fizzFilter.frequency.rampTo(7000 - fast * 2500, 0.08); // 速いほど帯域が広がってシュワッと
    audio.gwoonPan.pan.rampTo(pan * 0.6, 0.1);
    const grain = Math.min(1, pushed / 150);
    audio.grainGain.gain.rampTo(grain * 0.08, 0.1);
    audio.grainFilter.frequency.rampTo(800 + grain * 1200, 0.1);
  }

  // ---------- 入力 ----------
  function receive(event, d = {}) {
    const sourceId = d.sourceId || 'local';
    if (event === 'voice') {
      hearVoice(sourceId, d);
      return;
    }
    if (event === 'shake') {
      if (d.strength > 0) glitch(d.strength);
      return;
    }
    if (event === 'source-left') {
      const s = active.get(sourceId);
      if (s) endStroke(s);
      active.delete(sourceId);
      removeSinger(sourceId);
      lastSpot.delete(sourceId);
      return;
    }
    if (event === 'draw-clear') {
      clearDrawing(sourceId);
      return;
    }
    if (event !== 'draw') return;
    drawActivity = Math.min(1, drawActivity + 0.12);
    const p = toWorld(d.x, d.y);
    lastSpot.set(sourceId, p.clone()); // 声の息は、描いていないときもここから出る
    let current = active.get(sourceId);
    if (d.type === 'start') {
      if (current) endStroke(current);
      active.set(sourceId, newStroke(p, sourceId, d.hue));
      return;
    }
    if (!current) return; // start を取りこぼした場合は無視
    current.target.copy(p); // 筆先はこの位置を追いかける
    if (d.type === 'end') {
      glideStroke(current); // すぐには終わらず、勢いで少し滑ってから終わる
      active.delete(sourceId);
    }
  }

  // HUD 用の数値
  const stats = () => ({
    draw: drawActivity,
    voice: Math.min(1, voiceLevel),
    shake: Math.min(1, shakeEnergy),
    strokes: strokeTotal,
  });

  // ---------- Loop ----------
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta(),
      t = clock.elapsedTime,
      now = performance.now();
    const sdt = Math.min(Math.max(dt, 1e-4), 1 / 30); // タブ復帰時などの大きな dt で動きが暴れないようにする

    updateVoice(sdt, t);
    updateTerrain(t, voiceLevel);

    for (const s of strokes) updateStroke(s, sdt, now);
    gridBuilt = false; // マス目は、押しのける必要があるフレームだけ作り直す
    let pushed = 0;
    for (const s of strokes) if (s.active) pushed += avoidHead(s, now);
    updateFragments(sdt);
    updateResidue(now, sdt, t);
    updateDust(sdt, t);
    updateParticles(sdt);

    for (let i = bars.length - 1; i >= 0; i--) {
      const b = bars[i],
        k = (now - b.userData.born) / b.userData.life;
      if (k >= 1) {
        scene.remove(b);
        b.material.dispose();
        bars.splice(i, 1);
        continue;
      }
      b.visible = Math.random() > 0.15; // ちらつき
      b.material.opacity *= 0.97;
    }

    updateSound(pushed);
    if (audio) {
      // 振りの強さ → ブーンの音量と明るさ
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
