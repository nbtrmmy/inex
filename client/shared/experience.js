import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { createBall } from './ball.js';
import { createFluidField, createWake } from './fluid-field.js';
import { createFloor, FLOOR_Y } from './floor.js';

// 共有画面とスマホの両方で使う描画と音。
// receive(event, data) に入力を渡す。data.sourceId で端末を区別する(スマホ自身は 'local')。
export function createExperience() {
  const LIME = new THREE.Color(0xb8ff1f);
  const WHITE = new THREE.Color(0xf2f2f2);
  const AGED = new THREE.Color(0xd6d6d6); // 乾いた筆の色
  const BG = 0x151515;

  // ---------- Scene ----------
  const WORLD_H = 10; // ワールドの高さ(横幅は画面比率で決まる)
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  // 描画解像度は常に 2 倍(スーパーサンプリング)。1 ピクセル以下の細かい粒を、縮小でなめらかに混ぜて「すりつぶした」細かさにする。重い機材は ?pr=1.5 や ?pr=1 で下げる
  const PR = Number(new URLSearchParams(location.search).get('pr')) || 2;
  renderer.setPixelRatio(PR);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  let worldW = WORLD_H;
  let floorRef = null; // 床(あとで作る)。画面の大きさが変わったら板の幅も合わせる
  // 光のにじみ(ブルーム)。控えめに: しきい値を高くして、いちばん明るい芯だけが光り、点の粒立ちは残す。?bloom=0 で切れる
  const BLOOM_ON = new URLSearchParams(location.search).get('bloom') !== '0';
  const BLOOM_STRENGTH = 0.2; // 光の強さ
  const BLOOM_RADIUS = 0.2; // にじみの広がり(小さいほど締まる)
  const BLOOM_THRESHOLD = 1.0; // これより明るい所だけ光る(煙・背景は光らない)
  const BLOOM_PULSE = 0.2; // みんなが勢いよく動くとき、強さが増える割合
  const BLOOM_MAX = 0.4; // 強さの上限(50 人でも白飛びさせない)
  let composer = null,
    bloomPass = null;
  if (BLOOM_ON) {
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: PR >= 2 ? 0 : 4 });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  }
  // 画面の脈動(みんなの操作の勢いで、画面全体が呼吸する。特定の人は追わない)
  const ZOOM_BASE = 1.08; // 常に少し寄っておく(揺れて端が見えないように)
  const ZOOM_PUSH = 0.2; // みんなが勢いよく動くと、さらに寄る
  const PULSE_GAIN = 0.25; // 勢いの合計がどれだけ早く最大に近づくか(大きいほど少人数でも効く)
  const PULSE_W = 4; // 脈動の速さ
  const PULSE_ZETA = 0.35; // 上がるときの弾み(小さいほど行き過ぎて揺り戻す)
  const SWAY = 0.28; // 脈動が強いときのゆるい揺れ(ワールド単位)
  const ROLL = 0.014; // 脈動が強いときのわずかな傾き(ラジアン)
  const cam = { e: 0, ev: 0 };

  function resize() {
    const w = innerWidth,
      h = innerHeight;
    renderer.setSize(w, h);
    if (composer) composer.setSize(w, h);
    worldW = WORLD_H * (w / h);
    camera.left = -worldW / 2;
    camera.right = worldW / 2;
    camera.top = WORLD_H / 2;
    camera.bottom = -WORLD_H / 2;
    camera.updateProjectionMatrix();
    if (floorRef) floorRef.resize(worldW);
  }
  addEventListener('resize', resize);
  resize();

  const tmpC = new THREE.Color(),
    tmpA = new THREE.Color(),
    tmpB = new THREE.Color(),
    bgColor = new THREE.Color(BG);
  const smooth = (k) => k * k * (3 - 2 * k);

  // ---------- 奥行き: 高さで決まる(+ 離した煙は時間でも沈む) ----------
  // 上へ行くほど奥(小さく暗い)、下の床へ近づくほど手前(大きく明るい)。誰でも上にも下にも行けるので、人によるちがいではなく「いる高さ」のちがい。
  // 落ちる玉は手前へ近づいて大きくなり、浮かぶ玉は遠ざかって小さくなる。離した煙は、さらに時間とともに奥へ沈む
  const AVOID_R = 0.675; // くり抜く穴の半径(光の玉より大きく、まわりに粒の輪ができる)
  const TOP_REF = 4.4; // いちばん奥になる高さ(スマホの上端より少し上)
  const DEPTH_SIZE = [0.25, 2.0]; // 大きさの倍率(奥 = 空の高い所, 手前 = 床の近く)
  const DEPTH_LIGHT = [0.12, 0.95]; // 明るさの倍率(奥, 手前)
  const RECEDE = 40; // 離した煙が時間で奥へ沈みきるまでの秒数
  const SINK_SIZE = 0.7,
    SINK_LIGHT = 0.4; // 沈みきった煙の大きさ・明るさ(沈む前に対する倍率)
  const clamp01 = (k) => Math.min(1, Math.max(0, k));
  const nearAt = (y) => clamp01((TOP_REF - y) / (TOP_REF - FLOOR_Y)); // 1 = 手前(床の近く), 0 = 奥(空の高い所)
  const sizeAt = (y) => DEPTH_SIZE[0] + nearAt(y) * (DEPTH_SIZE[1] - DEPTH_SIZE[0]);
  const lightAt = (y) => DEPTH_LIGHT[0] + nearAt(y) * (DEPTH_LIGHT[1] - DEPTH_LIGHT[0]);
  const zAt = () => -2.9;
  // 玉の底が床に着く高さ。玉の半径は高さで決まるので、y - R(y) = 床 を解けば定数になる(傾きが小さいので 3 回で収束)
  const ballR = (y) => AVOID_R * sizeAt(y) * 0.96;
  let FLOOR_REST_Y = FLOOR_Y + ballR(FLOOR_Y + 1);
  for (let i = 0; i < 3; i++) FLOOR_REST_Y = FLOOR_Y + ballR(FLOOR_REST_Y);

  // 入力は 0..1 の座標。ワールド座標に変換する
  // 真横から見た世界: スマホの縦はそのまま「高さ」。上 = 空の高い所、下 = 床のすぐ上(床に当たるのは、下へ放ったときだけ)
  const TOP_Y = 3.9; // スマホの一番上が着く高さ
  const REACH_Y = FLOOR_REST_Y + 0.12; // スマホの一番下が着く高さ(玉の底が床に着く、ほんの少し上)
  const toWorld = (x, y) => new THREE.Vector3((x - 0.5) * worldW, TOP_Y + (REACH_Y - TOP_Y) * y, 0);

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
  // 上下の世界(床は floor.js の FLOOR_Y)。下へ放ると落ちて飛び散り、上へ放つとフワッとほどける
  const GRAVITY = 28; // 落ちる加速(ワールド単位/秒²)
  const FLING = 7; // 離す瞬間の縦の速さがこれ以上で、放ったことにする(下 = 落下, 上 = 浮上)
  const RISE_BUOY = 3; // 浮上中の浮力
  const RISE_V_MAX = 12; // 浮上の初速の上限(画面の外まで飛ばない)
  const RISE_TIME = 1.8; // 浮上してほどけきるまでの秒数
  const PRESS_MIN = 5; // 指で床へ押し付けたとき、この速さ以上でつぶれて小さくはねる
  const SPLASH_N = 3600; // 床に落ちたときの、しぶきの粒の数(最大)
  const SPLASH_SMOKE = 280; // 床を這う煙の粒の数(最大)
  const REFLECT_ON = new URLSearchParams(location.search).get('reflect') !== '0'; // ?reflect=0 で映り込みを切る(重いとき)
  const REFLECT_REACH = 1.6; // 床からこの高さより上の玉は映らない
  const REFLECT_MAX = 8; // 映り込みを描く玉の最大数
  const REFLECT_DIM = 0.32; // 映り込みの明るさ
  const strokes = [];
  const active = new Map(); // 端末ごとの、描いている途中の線
  let drawActivity = 0,
    strokeTotal = 0;

  // 光と粒のテクスチャ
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
    // 彗星の頭: 粒だけでできた 1 つの球(ball.js)。半径は煙があける穴 AVOID_R にぴったり合わせ、押しのけた粒が表面に重なるようにする
    const marker = new THREE.Group();
    const ball = createBall({ color, dotTex, PR, radius: AVOID_R / 1.04 });
    marker.add(ball.points);
    marker.position.set(p.x, p.y, 0.5);
    scene.add(mesh, tail, marker, ball.mirror);
    const s = {
      sourceId,
      color,
      mesh,
      tail,
      marker,
      ball,
      hue: typeof hue === 'number' ? hue : 0.24,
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
      mode: null, // null = 指で操作 / 'fall' = 下へ放って落ちている / 'rise' = 上へ放ってほどけている
      riseT0: 0,
      press: 0, // 床に押し付けられている度合い(0..1)
      lastHit: 0,
      tint: WHITE.clone().lerp(color, 0.3), // 煙の色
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
    // 縦へ強く放ったとき: 下 = 落ちる, 上 = フワッと浮いてほどける。それ以外は、勢いで少し滑って終わる
    const vy = s.mv.y,
      sp = Math.hypot(s.mv.x, s.mv.y);
    if (Math.abs(vy) > FLING && Math.abs(vy) > 0.55 * sp) {
      if (vy < 0) s.mode = 'fall';
      else {
        s.mode = 'rise';
        s.riseT0 = performance.now();
        s.mv.y = Math.min(s.mv.y, RISE_V_MAX);
      }
      return;
    }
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
    scene.remove(s.marker, s.ball.mirror);
    s.marker.children.forEach((m) => m.material.dispose());
    s.ball.dispose();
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
      const floorTop = FLOOR_REST_Y; // 玉の底が床に着く高さ(定数)
      let hit = 0; // 床に当たった瞬間の、落ちる速さ
      for (let i = 0; i < steps; i++) {
        if (s.mode === 'fall') {
          // 落下: 重力だけ(指はもう離れている)
          s.mv.y -= GRAVITY * h;
          s.mv.x *= Math.exp(-0.6 * h);
        } else if (s.mode === 'rise') {
          // 浮上: 強い抵抗と浮力で、ゆっくり昇る
          const dr = Math.exp(-2.2 * h);
          s.mv.x *= dr;
          s.mv.y = s.mv.y * dr + RISE_BUOY * h;
        } else {
          s.mv.x += (k * (s.target.x - s.pos.x) - c * s.mv.x) * h;
          s.mv.y += (k * (s.target.y - s.pos.y) - c * s.mv.y) * h;
        }
        s.pos.x += s.mv.x * h;
        s.pos.y += s.mv.y * h;
        if (s.pos.y < floorTop) {
          // 床より下へは行かない
          if (s.mv.y < 0) hit = Math.max(hit, -s.mv.y);
          s.pos.y = floorTop;
          if (s.mv.y < 0) s.mv.y = 0;
        }
      }
      if (hit > 0 && s.mode === 'fall') {
        // 落ちて床に当たった: 粒が冠のように飛び散り、玉はなくなる
        splash(s, hit, 1);
        s.mode = null;
        endStroke(s);
        s.swell = 0;
      } else if (hit > PRESS_MIN && now - s.lastHit > 140) {
        // 指で床へ押し付けた: 玉はつぶれて、小さくはねる(玉は残る)
        s.lastHit = now;
        s.press = Math.max(s.press, Math.min(1, 0.3 + hit / 40));
        splash(s, hit, 0.22);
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
      if (s.speed > FAST && now - s.lastBurst > 160) {
        s.lastBurst = now;
        burst(s, speed);
      } // グオ
      emitTail(s, speed, dt);
      if (s.mode === 'rise') {
        // 浮かびながら、雲のようにもくもくと煙をふくらませる
        const kk = clamp01((now - s.riseT0) / 1000 / RISE_TIME);
        const n = Math.floor(dt * 110 * (0.3 + kk) + Math.random());
        const Rb = AVOID_R * s.size * 0.9;
        for (let j = 0; j < n; j++) {
          const a = Math.random() * Math.PI * 2,
            rr = Rb * Math.sqrt(Math.random()),
            o = 0.3 + Math.random() * 0.9;
          addResidue(s.pos.x + Math.cos(a) * rr, s.pos.y + Math.sin(a) * rr, Math.cos(a) * o, Math.sin(a) * o + 0.6, now, s.sourceId, s.tint, 1);
        }
      }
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
        });
      }
    } else if (s.swell > 0) {
      s.swell = Math.max(0, s.swell - dt * 1.6); // 離すと尾がすっと縮む
    }

    if (s.marker) {
      s.size = sizeAt(s.pos.y);
      s.marker.position.set(s.pos.x, s.pos.y, zAt());
      s.marker.scale.setScalar(s.size);
      if (s.active && s.speed > 0.5) {
        // 進む向きへ回す(角度の折り返しに注意して、なめらかに追いかける)
        let da = Math.atan2(s.vel.y, s.vel.x) - s.heading;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        s.heading += da * Math.min(1, dt * 10);
      }
      s.ball.update(dt, now * 0.001, s.vel.x, s.vel.y, s.speed, Math.min(1, s.speed / FAST), s.size);
      s.press *= Math.exp(-7 * dt);
      s.ball.setPress(s.press);
      if (s.mode === 'rise') {
        // 浮上: 殻がほどけて薄れ、ほどけきったら玉は消える
        const kd = clamp01((now - s.riseT0) / 1000 / RISE_TIME);
        s.ball.setDissolve(smooth(kd));
        if (kd >= 1) {
          s.mode = null;
          endStroke(s);
          s.swell = 0;
        }
      }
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
        ps.set(ax + (bx - ax) * k, py, zAt());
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

  // --- 玉の光: 玉を光源にして、近くの軌跡の粒(煙の跡・塵の尾)だけを強く照らす ---
  // ブルームは強くせず(にじむとクリアさが消える)、粒そのものを明るく・白くする。L/(1+L) で頭打ちにするので重なっても白飛びしない
  const MAX_LIGHTS = 24;
  const LIGHT_GAIN = 1.6; // 玉のすぐ近くで、粒が最大で何倍明るくなるか(1 + この値)
  const LIGHT_R = 2.4; // 照らす半径(玉の大きさに対する倍率)
  const lightU = {
    uLights: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4()) },
    uLightN: { value: 0 },
  };
  const LIGHT_DECL = `uniform vec4 uLights[${MAX_LIGHTS}];\nuniform int uLightN;`;
  const LIGHT_APPLY = `
	{
		float L = 0.0;
		for (int i = 0; i < ${MAX_LIGHTS}; i++) {
			if (i >= uLightN) break;
			vec2 d = transformed.xy - uLights[i].xy;
			float f = max(0.0, 1.0 - dot(d, d) / (uLights[i].z * uLights[i].z));
			L += uLights[i].w * f * f * f;
		}
		L = L / (1.0 + L);
		vColor.rgb *= 1.0 + ${LIGHT_GAIN.toFixed(2)} * L;
		vColor.rgb = mix(vColor.rgb, vec3(max(vColor.r, max(vColor.g, vColor.b))), 0.25 * L);
	}`;

  // --- 3. 塵の尾(核からこぼれ、太陽風に流されて曲がる。消える) ---
  const P_MAX = 60000;
  const P_SIZE = 0.7; // 粒の大きさ(px)
  const P_RATE = 80; // 粒の出る量(大きいほど多い)
  const P_FAST_SPEED = 4; // 粒の速さ(ワールド単位/秒)がこれ以上なら「速い」
  const P_SLOW_LIGHT = 1.2,
    P_FAST_LIGHT = 1.8; // 遅い粒は少し暗く、速い粒は明るく
  const WIND_X = 0.25,
    WIND_Y = 0.45; // 太陽風。粒は少しずつこの向きへ流され、尾が曲がる(重さのない粒だけ)
  const GRAV_P = 20; // しぶきの粒にかかる重力
  const BOUNCE = 0.3; // しぶきの粒が床ではね返る強さ
  const SPLASH_GAIN = 2.4; // しぶきの粒の明るさ(ふつうの塵に対する倍率)。白い飛沫として、はっきり見せる
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(P_MAX * 3),
    pCol = new Float32Array(P_MAX * 3);
  const pVel = new Float32Array(P_MAX * 2),
    pAge = new Float32Array(P_MAX),
    pLife = new Float32Array(P_MAX),
    pTint = new Float32Array(P_MAX),
    pGrav = new Float32Array(P_MAX); // 0 = ふつうの塵(太陽風で流れる), 1 = しぶき(重力で落ちる)
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const pSpark = new Float32Array(P_MAX); // 1 = 大きくきらめく粒(約 1 割)
  pGeo.setAttribute('aSpark', new THREE.BufferAttribute(pSpark, 1));
  const makeParticleMat = () => {
    const m = new THREE.PointsMaterial({
      size: P_SIZE * PR,
      sizeAttenuation: false,
      vertexColors: true,
      map: dotTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uLights = lightU.uLights;
      sh.uniforms.uLightN = lightU.uLightN;
      sh.vertexShader = sh.vertexShader
        .replace('uniform float size;', 'uniform float size;\nattribute float aSpark;\n' + LIGHT_DECL)
        .replace('#include <begin_vertex>', '#include <begin_vertex>' + LIGHT_APPLY)
        .replace(
          'gl_PointSize = size;',
          'float ps = size * (1.0 + aSpark);\n\tgl_PointSize = max(ps, 1.0);\n\tvColor.rgb *= min(1.0, ps * ps) * mix(1.0, 0.4, aSpark);' // 1 ピクセル未満の粒は暗くする。きらめく粒(約 1 割)は 2 倍の大きさで、1 粒を暗くする
        );
    };
    return m;
  };
  const pMat = makeParticleMat();
  const particles = new THREE.Points(pGeo, pMat);
  particles.frustumCulled = false;
  particles.position.z = 0.2;
  scene.add(particles);
  // 水面への映り込み: 同じ粒を床の高さで上下に反転し、暗く重ねる
  const pMirror = new THREE.Points(pGeo, makeParticleMat());
  pMirror.material.color.setScalar(REFLECT_DIM);
  pMirror.frustumCulled = false;
  pMirror.position.set(0, 2 * FLOOR_Y, 0.2);
  pMirror.scale.y = -1;
  pMirror.visible = REFLECT_ON;
  scene.add(pMirror);
  let pNext = 0;
  function resetParticles() {
    pAge.fill(1);
    pLife.fill(0);
    for (let i = 0; i < P_MAX; i++) pPos[i * 3] = 9999;
  }
  resetParticles();

  function spawnParticle(x, y, vx, vy, life, tint, grav = 0) {
    const i = pNext;
    pGrav[i] = grav;
    pNext = (pNext + 1) % P_MAX;
    pPos[i * 3] = x;
    pPos[i * 3 + 1] = y;
    pPos[i * 3 + 2] = zAt();
    pVel[i * 2] = vx;
    pVel[i * 2 + 1] = vy;
    pAge[i] = 0;
    pLife[i] = life;
    pTint[i] = tint;
    pSpark[i] = Math.random() < (grav > 0 ? 0.3 : 0.1) ? 1 : 0; // 動く粒のちらつきを避けるため、湧いた時に決める。しぶきは大きい粒を多めに
  }
  function emitTail(s, speed, dt) {
    const count = Math.min(200, Math.floor(1 + speed * dt * P_RATE + Math.random())); // 止まっていても少しこぼれる。速いほど多い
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
  // 床に落ちた: 粒が冠のように外へ・上へ飛び散り(重力で落ちて、床ではね、横へ滑る)、煙が床を這い、水面に波紋が広がる。
  // k = 1 は落下。0.2 前後は、指で床へ押し付けたときの小さなしぶき
  function splash(s, impact, k) {
    const R = AVOID_R * s.size * 0.96,
      imp = Math.min(1, impact / 40),
      big = 0.6 + 0.4 * s.size, // 大きい玉(床に近い)ほど、しぶきも多く、勢いよく
      now = performance.now();
    const n = Math.floor(SPLASH_N * k * (0.35 + 0.65 * imp) * big),
      base = (4.5 + impact * 0.3) * big;
    for (let j = 0; j < n; j++) {
      const side = Math.random() < 0.5 ? -1 : 1,
        e = Math.pow(Math.random(), 1.5) * 1.35, // 床からの仰角(低く広がる粒が多く、高く跳ねる粒が少し)
        v = base * (0.3 + Math.random() * 0.9);
      spawnParticle(
        s.pos.x + side * R * 0.9 * Math.random(),
        FLOOR_Y + 0.02 + Math.random() * 0.25,
        side * Math.cos(e) * v * 1.25,
        Math.sin(e) * v * 1.1 + 0.8,
        0.9 + Math.random() * 1.5,
        Math.random() < 0.35 ? 1 : 0,
        1
      );
    }
    const m = Math.floor(SPLASH_SMOKE * k * (0.4 + 0.6 * imp) * big);
    for (let j = 0; j < m; j++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      addResidue(
        s.pos.x + (Math.random() - 0.5) * R * 2,
        FLOOR_Y + 0.02 + Math.random() * 0.25,
        side * (1 + Math.random() * Math.random() * 5) * (0.6 + imp),
        Math.random() * 0.6,
        now,
        s.sourceId,
        s.tint,
        0.08
      );
    }
    if (floorRef) floorRef.ripple(s.pos.x, (0.45 + 0.7 * imp) * Math.min(1, k + 0.3));
    cam.ev += 1.6 * imp * k; // 画面がどんと一度だけ揺れる
    if (k >= 0.6) soundThud(imp);
    else soundTick(0);
  }
  function updateParticles(dt) {
    const drag = Math.exp(-1.6 * dt),
      dragAir = Math.exp(-0.45 * dt),
      slide = Math.exp(-2.5 * dt);
    for (let i = 0; i < P_MAX; i++) {
      if (pAge[i] >= pLife[i]) continue;
      pAge[i] += dt;
      const g = pGrav[i];
      if (g > 0) {
        // しぶき: 空気の抵抗は小さく、重力で落ちる
        pVel[i * 2] *= dragAir;
        pVel[i * 2 + 1] = pVel[i * 2 + 1] * dragAir - GRAV_P * g * dt;
      } else {
        pVel[i * 2] = pVel[i * 2] * drag + WIND_X * dt;
        pVel[i * 2 + 1] = pVel[i * 2 + 1] * drag + WIND_Y * dt;
      }
      pPos[i * 3] += pVel[i * 2] * dt;
      pPos[i * 3 + 1] += pVel[i * 2 + 1] * dt;
      if (pPos[i * 3 + 1] < FLOOR_Y) {
        // 床: しぶきは弱くはね返って、床の上を横へ滑る。ふつうの塵は床の上にとどまる
        pPos[i * 3 + 1] = FLOOR_Y;
        if (g > 0) {
          pVel[i * 2 + 1] = pVel[i * 2 + 1] < -0.7 ? -pVel[i * 2 + 1] * BOUNCE : 0;
          pVel[i * 2] *= slide;
        } else if (pVel[i * 2 + 1] < 0) pVel[i * 2 + 1] = 0;
      }
      pPos[i * 3 + 2] = zAt();
      const life = Math.max(0, 1 - pAge[i] / pLife[i]);
      const spd = Math.min(1, Math.hypot(pVel[i * 2], pVel[i * 2 + 1]) / P_FAST_SPEED);
      const hot = P_SLOW_LIGHT + (P_FAST_LIGHT - P_SLOW_LIGHT) * spd; // 速い粒ほど白く強く(1 を超えた分だけブルームで光る)
      tmpB.copy(pTint[i] ? LIME : WHITE).multiplyScalar(life * life * 0.85 * hot * lightAt(pPos[i * 3 + 1]) * (g > 0 ? SPLASH_GAIN : 1)); // 加算合成なので、暗くするほど消える
      pCol[i * 3] = tmpB.r;
      pCol[i * 3 + 1] = tmpB.g;
      pCol[i * 3 + 2] = tmpB.b;
      if (life === 0) pPos[i * 3] = 9999;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.aSpark.needsUpdate = true;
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
  const BUOY = 1.2; // 煙の浮力(粒ごとの buoy を掛ける)
  const RES_LIME = bgColor.clone().lerp(LIME, 0.45);
  const rGeo = new THREE.BufferGeometry();
  const rPos = new Float32Array(RES_MAX * 3),
    rCol = new Float32Array(RES_MAX * 3);
  rGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
  rGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  rGeo.setDrawRange(0, 0);
  // 奥行き: 粒ごとに「手前 / 奥」の値(-1..1)を持たせ、シェーダーで 3 つに効かせる
  //  1. 大きさ: 手前の粒は大きく、奥の粒は小さい   2. 明るさ: 手前は明るく、奥は暗い
  //  3. 視差: 視点をゆっくり揺らすと、手前の粒ほど大きく動く(奥行きがいちばん伝わる)
  const rDepth = new Float32Array(RES_MAX);
  for (let i = 0; i < RES_MAX; i++) rDepth[i] = (Math.random() + Math.random() - 1) * 1.15; // 中央(= 球の面)に多く、両端は少なめ
  rGeo.setAttribute('aDepth', new THREE.BufferAttribute(rDepth, 1));
  // 奥へ沈む: 粒ごとに湧いた時刻(秒)を持たせ、シェーダーで「経った時間 → 小さく暗く」にする(CPU は毎フレーム触らない)
  const rBorn = new Float32Array(RES_MAX);
  rGeo.setAttribute('aBorn', new THREE.BufferAttribute(rBorn, 1));
  const resUniforms = { uPar: { value: new THREE.Vector2() }, uClock: { value: 0 } };
  // 細かい粒を密に: 同じ位置バッファを 3 回描き、2 回目以降は粒ごとに少しずらす(JS の計算と転送は増やさない)
  const RES_COPIES = 6;
  const resMats = [];
  for (let c = 0; c < RES_COPIES; c++) {
    const m = new THREE.PointsMaterial({
      size: 0.5 * PR,
      sizeAttenuation: false,
      vertexColors: true,
      map: dotTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uPar = resUniforms.uPar;
      sh.uniforms.uClock = resUniforms.uClock;
      sh.uniforms.uCopy = { value: c };
      sh.uniforms.uLights = lightU.uLights;
      sh.uniforms.uLightN = lightU.uLightN;
      sh.vertexShader = sh.vertexShader
        .replace('uniform float size;', 'uniform float size;\nattribute float aDepth;\nattribute float aBorn;\nuniform float uClock;\nuniform vec2 uPar;\nuniform float uCopy;\n' + LIGHT_DECL)
        .replace(
          '#include <color_vertex>',
          `#include <color_vertex>
\tfloat sink = clamp((uClock - aBorn) / ${RECEDE.toFixed(1)}, 0.0, 1.0);
\tsink = sink * sink * (3.0 - 2.0 * sink);
\tvColor.rgb *= (1.0 + aDepth * 0.45) * 1.3 * mix(1.0, ${SINK_LIGHT.toFixed(3)}, sink);`
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n\ttransformed.xy += aDepth * uPar;\n\ttransformed.xy += (fract(sin(vec2(aDepth * 91.7 + uCopy * 13.1, aDepth * 57.3 + uCopy * 7.7)) * 43758.5453) - 0.5) * 0.12 * step(0.5, uCopy);' + LIGHT_APPLY
        )
        .replace('gl_PointSize = size;', `float sp = (1.0 - step(0.5, uCopy)) * step(0.9, fract(aDepth * 137.0));\n\tfloat ps = size * (1.0 + aDepth * 0.5) * (1.0 + 1.2 * sp) * mix(1.0, ${SINK_SIZE.toFixed(3)}, sink);\n\tgl_PointSize = max(ps, 1.0);\n\tvColor.rgb *= min(1.0, ps * ps) * mix(1.0, 0.3, sp);`);
    };
    resMats.push(m);
    const pts = new THREE.Points(rGeo, m);
    pts.name = 'residue';
    pts.frustumCulled = false;
    pts.position.z = 0;
    scene.add(pts);
  }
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
    rPos[i * 3 + 2] = zAt();
    rBorn[i] = r.born * 0.001;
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

  function addResidue(x, y, vx, vy, now, sourceId, tint, buoy = 0.25) {
    y = Math.max(y, FLOOR_Y + 0.02); // 床より下には湧かない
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
      buoy, // 浮力: 上へ動いて出した煙ほど、もくもくと立ち上る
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
    // 上へ動いたときは、ふくらんで浮かぶ雲(幅が広く、浮力が強い)。下へ動いたときは、細い筋を残す
    const up = clamp01(s.vel.y / FAST),
      down = clamp01(-s.vel.y / FAST);
    const spread = SMOKE_SPREAD * (0.6 + slow * 0.7) * sizeAt((y0 + y1) / 2) * (1 + 0.6 * up - 0.3 * down);
    const buoy = 0.2 + 1.3 * up - 0.15 * down;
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
        tint,
        buoy
      );
    }
  }
  function updateResidue(now, dt, t) {
    resUniforms.uClock.value = now * 0.001;
    // 視点の揺れ(ゆっくり円を描く)。手前の粒ほど大きくずれて見える
    resUniforms.uPar.value.set(Math.sin(t * 0.37) * 0.32, Math.cos(t * 0.29) * 0.18);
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
      r.vy = r.vy * drag + (flow.y * SMOKE_FLOW + r.buoy * BUOY) * move * dt;
      r.x += r.vx * move * dt;
      r.y += r.vy * move * dt;
      if (r.y < FLOOR_Y + 0.02) {
        // 床より下へは行かない(床の上を横へ流れる)
        r.y = FLOOR_Y + 0.02;
        if (r.vy < 0) r.vy = 0;
      }
      writeResidue(r.i, r, k);
      if (move > 0 || k < 1) settling[w++] = r;
      else r.moving = false;
    }
    settling.length = w;
    if (!anyDirty && !resAll) return;
    for (const attr of [rGeo.attributes.position, rGeo.attributes.color, rGeo.attributes.aBorn]) {
      attr.clearUpdateRanges();
      if (!resAll) {
        for (let c = 0; c < dirtyChunks.length; c++) {
          if (!dirtyChunks[c]) continue;
          let e = c;
          while (e + 1 < dirtyChunks.length && dirtyChunks[e + 1]) e++; // 続いている塊はまとめて送る
          attr.addUpdateRange((c << CHUNK_BITS) * attr.itemSize, ((e - c + 1) << CHUNK_BITS) * attr.itemSize);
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
          r.y = Math.max(hy + uy * edge, FLOOR_Y + 0.02);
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

  // --- 5. 分裂(グオ): 破片が飛び、小さな粒の尾を引いて消える(何も残さない) ---
  const frags = []; // 飛んでいる途中の破片
  const m4 = new THREE.Matrix4(),
    q4 = new THREE.Quaternion(),
    sc = new THREE.Vector3(),
    ps = new THREE.Vector3();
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
        frags.splice(i, 1);
      }
    }
  }

  // --- 背景の流体(全員で共有する。GPU で 15 万粒。彗星が近くを通ると巻き込まれ、光る) ---
  const field = createFluidField({ renderer, PR, dotTex, LIME, worldW });
  scene.add(field.points);
  // 航跡: 彗星の頭と歌う口から流れ出す、その人の色の流体(いま動いている部分)
  const wake = createWake({ renderer, PR, dotTex });
  scene.add(wake.points);
  // 床と水面(下へ放った玉が落ちて当たる所。波紋が広がる)
  const floor = createFloor({ worldW });
  scene.add(floor.mesh);
  floorRef = floor;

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

    if (!strokes.length) {
      field.reset(worldW);
      wake.reset();
      resetParticles();
      floor.clear();
    } // 誰の線も残っていなければ、星と粒も元に戻す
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

    // ドッ(低いノイズの打音)と、シャッ(高いノイズ): 玉が床に落ちたとき
    const thudFilter = new Tone.Filter({ type: 'lowpass', frequency: 220, Q: 0.7 }).connect(limiter);
    const thud = new Tone.NoiseSynth({
      noise: { type: 'brown' },
      envelope: { attack: 0.003, decay: 0.3, sustain: 0 },
    }).connect(thudFilter);
    const splashFilter = new Tone.Filter({ type: 'highpass', frequency: 3500, Q: 0.6 }).connect(limiter);
    const splashSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.004, decay: 0.38, sustain: 0 },
    }).connect(splashFilter);
    splashSynth.volume.value = -22;

    audio = {
      thud,
      splashSynth,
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
  function soundThud(k) {
    if (!audio) return;
    audio.thud.volume.value = -14 + 10 * k;
    audio.thud.triggerAttackRelease(0.3);
    audio.splashSynth.volume.value = -26 + 8 * k;
    audio.splashSynth.triggerAttackRelease(0.38);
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
    if (event === 'voice' || event === 'shake') return; // 声と振りは、いまは画面に出さない(9a34c06 に戻すと復活する)
    if (event === 'source-left') {
      const s = active.get(sourceId);
      if (s) endStroke(s);
      active.delete(sourceId);
      return;
    }
    if (event === 'draw-clear') {
      clearDrawing(sourceId);
      return;
    }
    if (event !== 'draw') return;
    drawActivity = Math.min(1, drawActivity + 0.12);
    const p = toWorld(d.x, d.y);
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
    strokes: strokeTotal,
  });

  // ---------- Loop ----------
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta(),
      t = clock.elapsedTime,
      now = performance.now();
    const sdt = Math.min(Math.max(dt, 1e-4), 1 / 30); // タブ復帰時などの大きな dt で動きが暴れないようにする

    for (const s of strokes) updateStroke(s, sdt, now);
    gridBuilt = false; // マス目は、押しのける必要があるフレームだけ作り直す
    let pushed = 0;
    for (const s of strokes) if (s.active) pushed += avoidHead(s, now);
    updateFragments(sdt);
    updateResidue(now, sdt, t);
    const heads = [];
    for (const s of strokes) if (s.marker && heads.length < 64) heads.push(s);
    {
      // 玉の光: 強い順に MAX_LIGHTS 個まで
      const lit = heads
        .map((s) => ({ s, w: s.swell * lightAt(s.pos.y) * (0.7 + 0.3 * Math.min(1, s.speed / FAST)) }))
        .filter((o) => o.w > 0.01)
        .sort((a, b) => b.w - a.w)
        .slice(0, MAX_LIGHTS);
      lit.forEach((o, i) => lightU.uLights.value[i].set(o.s.pos.x, o.s.pos.y, LIGHT_R * o.s.size, o.w));
      lightU.uLightN.value = lit.length;
    }
    field.update(sdt, t, { heads, worldW });
    // 航跡の発生源: 彗星の頭(速いほど多く出る)
    const emitters = heads.map((s) => ({
      x: s.pos.x,
      y: s.pos.y,
      vx: s.vel.x,
      vy: s.vel.y,
      hue: s.hue,
      rate: 0.25 + 0.75 * Math.min(1, s.speed / FAST),
    }));
    wake.update(sdt, t, { emitters });
    updateParticles(sdt);
    floor.update(sdt, t);
    {
      // 映り込み: 床に近い玉(いちばん近い REFLECT_MAX 個まで)だけ、床の下へ上下反転して置く。近いほど濃い
      for (const s of heads) s.ball.mirror.visible = false;
      if (REFLECT_ON) {
        heads
          .filter((s) => s.pos.y < FLOOR_Y + REFLECT_REACH)
          .sort((a, b) => a.pos.y - b.pos.y)
          .slice(0, REFLECT_MAX)
          .forEach((s) => {
            const near = 1 - (s.pos.y - FLOOR_Y) / REFLECT_REACH;
            const m = s.ball.mirror;
            m.visible = true;
            m.position.set(s.pos.x, 2 * FLOOR_Y - s.pos.y, zAt() - 0.1);
            m.scale.set(s.size, -s.size, 1);
            m.material.uniforms.uDim.value = REFLECT_DIM * clamp01(near * 1.4);
          });
      }
    }

    updateSound(pushed);
    drawActivity *= Math.pow(0.3, dt);
    // 画面の脈動: 誰か一人を追うのではなく、みんなの勢いの合計で画面全体が呼吸する。
    // 描いている人が多く、速いほど、ぐっと迫って微かに揺れる(飽和するので 50 人でも暴れない)。止まるとゆっくり戻る
    let activity = 0;
    for (const s of strokes) if (s.active && s.marker) activity += Math.min(1, s.speed / FAST);
    const pulseTo = 1 - Math.exp(-activity * PULSE_GAIN);
    const pk = PULSE_W * PULSE_W,
      pc = 2 * (pulseTo > cam.e ? PULSE_ZETA : 0.9) * PULSE_W; // 上がるときは弾み、戻るときはゆったり
    const psteps = Math.ceil(dt / (1 / 120)),
      ph = dt / psteps;
    for (let i = 0; i < psteps; i++) {
      cam.ev += (pk * (pulseTo - cam.e) - pc * cam.ev) * ph;
      cam.e += cam.ev * ph;
    }
    const pe = Math.max(0, cam.e);
    camera.zoom = ZOOM_BASE + pe * ZOOM_PUSH;
    camera.updateProjectionMatrix();
    camera.position.x = Math.sin(t * 0.9) * SWAY * pe;
    camera.position.y = Math.cos(t * 0.7) * SWAY * 0.7 * pe;
    camera.rotation.z = Math.sin(t * 0.6) * ROLL * pe;

    if (composer) {
      bloomPass.strength = Math.min(BLOOM_MAX, BLOOM_STRENGTH * (1 + pe * BLOOM_PULSE));
      composer.render();
    } else renderer.render(scene, camera);
  });

  return { canvas: renderer.domElement, receive, startAudio, stats };
}
