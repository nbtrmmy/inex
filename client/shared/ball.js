import * as THREE from 'three';

// Draw の頭: 無数の粒だけでできた立体の球。
// 中を光で塗りつぶさず、細かい粒がぎっしり並んだ殻の密度で、球の形と陰影が見える。
//  - 粒は表面の薄い殻にほとんど集まる(ふちほど粒が重なって、リムが自然に明るくなる)。内側にも少し
//  - 動かすと塊が進む向きに押しつぶされ、後ろの粒が尾を引いて涙形に伸びる(粒ごとに遅れ方がちがう)
//  - 進む向きに合わせて転がる(回転軸は速度に垂直)。止まっていてもゆっくり息をして回る
// 数千粒を毎フレーム動かすので、位置も明るさも頂点シェーダーで計算する(CPU は回転を 1 つ渡すだけ)。
// 平行投影のカメラでも立体に見えるよう、粒の位置を球として回してから明るさを決める。

const LIGHT = new THREE.Vector3(-0.3, 0.45, 0.84).normalize();
const UP = new THREE.Vector3(0.3, 1, 0.2).normalize();
const _q = new THREE.Quaternion(),
  _axis = new THREE.Vector3(),
  _m4 = new THREE.Matrix4();

const VERT = /* glsl */ `
  uniform mat3 uRot;
  uniform vec2 uHead;
  uniform float uFast, uT, uR, uPx, uGain, uIdle;
  uniform float uDissolve, uPress, uRise; // ほどける(0..1) / 床に押し付けられる(0..1) / 上へ動いている(0..1)
  uniform vec2 uSway; // 止まっているときの漂いの速さ(0..1)。粒が少し遅れてついてくる
  uniform vec3 uColor, uLight;
  attribute float aRad, aLag, aPh, aSp, aSeed, aStray;
  varying vec3 vCol;
  void main() {
    // 玉に貼り付いた低周波のムラ(position は回転前なので、玉と一緒に回る)。粒が集まった塊とまばらな所を作る
    float cl = sin(position.x * 4.1 + 1.3) * sin(position.y * 3.7 + 0.4) + 0.7 * sin(position.z * 4.9 + position.x * 2.1 + 2.0) * sin(position.y * 2.3);
    float clump = clamp(0.5 + 0.35 * cl, 0.0, 1.0);
    vec3 w = uRot * position; // position = 球の上の向き(単位ベクトル)
    // 流体のように: 粒が表面をゆっくり渦を巻いて流れ(止まっていても)、球全体が呼吸してうねる
    vec3 fl = vec3(
      sin(w.y * 2.3 + uT * 0.7 + aPh * 0.15) + sin(w.z * 3.1 - uT * 0.5),
      sin(w.z * 2.1 + uT * 0.6) + sin(w.x * 3.3 + uT * 0.45 + aPh * 0.15),
      sin(w.x * 2.5 - uT * 0.65) + sin(w.y * 2.9 + uT * 0.55));
    w = normalize(w + 0.2 * fl);
    // 止まっているほど、体がゆっくり大きくうねる(生き物のように)。息をするように全体も膨らんだり縮んだりする
    float lobe = (0.1 + 0.09 * uIdle) * sin(dot(w, vec3(0.8, 0.5, 0.3)) * 2.4 + uT * 0.9) * sin(dot(w, vec3(-0.3, 0.7, 0.6)) * 2.0 - uT * 0.6);
    float breath = 0.045 * uIdle * (sin(uT * 1.1) + 0.4 * sin(uT * 2.3 + 1.0));
    float amp = 0.1 + 0.12 * uFast; // 表面のゆらぎ
    float n = 1.0 + breath + lobe + amp * (0.6 * sin(uT * aSp + aPh + w.x * 3.1) + 0.4 * sin(uT * 1.9 * aSp - aPh * 1.3 + w.y * 4.3));
    // はぐれ粒: 表面からふわっと外へ流れ出て、薄れて、また戻る(ふちから散る粒)
    float cyc = fract(uT * (0.06 + 0.05 * aSp) + aPh * 0.159);
    float stray = aStray * sin(3.14159 * cyc);
    float r = aRad * n * uR * (1.0 + 0.12 * uRise) * (1.0 + aStray * (0.55 + 0.9 * uRise) * cyc); // 上へ動くほど、ふわっとゆるんではぐれ粒が増える
    float dotv = dot(w.xy, uHead);
    float behind = 0.5 - 0.5 * dotv; // 0 = 進む側, 1 = 後ろ側
    float trail = uFast * uR * aLag * (0.3 + 2.2 * behind); // 後ろの粒ほど大きく遅れる
    float squash = uFast * uR * 0.14 * max(0.0, dotv); // 進む側は少しつぶれる
    // 漂っている間は、漂う向きの後ろへ粒が少し遅れてついてくる(ゼリーのような柔らかさ)
    float sl = length(uSway);
    vec2 sd = sl > 0.001 ? uSway / sl : vec2(0.0);
    float sb = 0.5 - 0.5 * dot(w.xy, sd);
    vec2 sway = sd * sl * uR * 0.3 * aLag * (0.3 + 1.2 * sb) * uIdle;
    // 疑似パース: 手前の粒は外へ、奥の粒は内へ。回すと視差が出て、平行投影でも球に見える
    vec3 p = vec3(w.xy * r * (1.0 + 0.18 * w.z) - uHead * (trail + squash) - sway, w.z * r);
    // 浮かんでほどける: 殻が広がって、粒が上へ昇る
    p.xy *= 1.0 + uDissolve * (0.6 + 0.9 * aSeed);
    p.y += uDissolve * uR * (0.3 + 1.4 * aLag);
    // 床に押し付けられる: 底を基準に縦へ縮み、横へ広がる
    p.y = -uR + (p.y + uR) * (1.0 - 0.38 * uPress);
    p.x *= 1.0 + 0.3 * uPress;

    // 陰影: 光の当たる側は明るく、影の側はほぼ暗い。ふちの光は光の当たる側だけ。小さなハイライトも
    float lam = dot(w, uLight);
    float diff = smoothstep(-0.25, 0.7, lam);
    float rim = pow(1.0 - abs(w.z), 3.0) * diff;
    vec3 hv = normalize(uLight + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(0.0, dot(w, hv)), 28.0);
    float zf = smoothstep(-1.0, 1.0, w.z);
    float depth = mix(0.12, 1.0, smoothstep(-0.9, 0.6, w.z)); // 奥の粒はうっすら透けて見える(手前に隠れて暗い)
    float front = smoothstep(0.0, 1.0, w.z); // 手前(見ている側)ほど明るい
    float b = (0.05 + 0.8 * diff + 0.5 * front + 0.45 * rim + 1.1 * spec) * depth * (0.4 + 0.6 * aRad) * (1.0 - 0.6 * aLag * uFast * behind);
    b *= 0.55 + 0.9 * clump; // 粒が集まった塊は明るく、まばらな所は暗い
    b *= mix(1.0, 1.3 * stray, aStray);
    b *= 1.0 - uDissolve; // ほどけるほど薄れる
    vCol = uColor * b * uGain * (0.7 + 0.6 * aSeed);
    float ps = uPx * (0.75 + 0.5 * aSeed) * (0.75 + 0.5 * diff) * (0.8 + 0.4 * zf) * (0.9 + 0.25 * clump); // 光の当たる粒・手前の粒は少し大きく
    float spark = step(0.9, aSeed); // 約 1 割は大きくきらめく粒(細かい粒の中に混ぜて、粒らしさを出す)
    ps *= (1.0 + 1.2 * spark) * (1.0 + 0.7 * uDissolve);
    gl_PointSize = max(ps, 1.0);
    vCol *= min(1.0, ps * ps) * mix(1.0, 0.3, spark); // 1 ピクセル未満の粒は、面積の分だけ暗くする。大きい粒は面積が増えた分、1 粒を暗くして全体の明るさを保つ
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity, uDim; // uDim: 映り込みは暗く
  varying vec3 vCol;
  void main() {
    float a = texture2D(uMap, gl_PointCoord).a;
    gl_FragColor = vec4(vCol * uOpacity * uDim, a);
    #include <colorspace_fragment>
  }
`;

export function createBall({ color, dotTex, PR = 1, radius = 0.5, count = 22000 }) {
  const R = radius;
  const group = new THREE.Group();

  // ---- 粒 ----
  const dir = new Float32Array(count * 3),
    rad = new Float32Array(count), // 中心からの距離(0..1)
    lag = new Float32Array(count), // 動いた時の遅れやすさ
    ph = new Float32Array(count),
    sp = new Float32Array(count),
    seed = new Float32Array(count),
    strayA = new Float32Array(count); // 1 = 表面から外へ流れ出るはぐれ粒
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    // 向きはフィボナッチ球で均等に敷き、少しずらして規則正しさを消す。半径は表面ほど密に、中心へなめらかにまばらに(殻と内側の段差を作らない)
    const yy = 1 - ((i + 0.5) / count) * 2,
      rr = Math.sqrt(1 - yy * yy),
      th = i * golden;
    const x = Math.cos(th) * rr + (Math.random() - 0.5) * 0.04,
      y = yy + (Math.random() - 0.5) * 0.04,
      z = Math.sin(th) * rr + (Math.random() - 0.5) * 0.04;
    strayA[i] = Math.random() < 0.04 ? 1 : 0;
    rad[i] = strayA[i] ? 1 : Math.pow(Math.random(), 0.18); // 殻を薄く: 粒を表面に集めて、ふちを締める
    const l = Math.hypot(x, y, z) || 1;
    dir.set([x / l, y / l, z / l], i * 3);
    lag[i] = Math.pow(Math.random(), 1.6);
    ph[i] = Math.random() * Math.PI * 2;
    sp[i] = 0.8 + Math.random() * 1.6;
    seed[i] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(dir, 3));
  geo.setAttribute('aRad', new THREE.BufferAttribute(rad, 1));
  geo.setAttribute('aLag', new THREE.BufferAttribute(lag, 1));
  geo.setAttribute('aPh', new THREE.BufferAttribute(ph, 1));
  geo.setAttribute('aSp', new THREE.BufferAttribute(sp, 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  geo.setAttribute('aStray', new THREE.BufferAttribute(strayA, 1));

  const base = new THREE.Color(0xffffff).lerp(color, 0.25);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: dotTex },
      uRot: { value: new THREE.Matrix3() },
      uHead: { value: new THREE.Vector2() },
      uFast: { value: 0 },
      uIdle: { value: 0 },
      uSway: { value: new THREE.Vector2() },
      uDissolve: { value: 0 },
      uPress: { value: 0 },
      uRise: { value: 0 },
      uT: { value: 0 },
      uR: { value: R },
      uPx: { value: 0.75 * PR },
      uGain: { value: 0.5 }, // 粒の数が増えた分、1 粒を暗くする(加算合成で白飛びさせない)
      uColor: { value: new THREE.Vector3(base.r, base.g, base.b) },
      uLight: { value: LIGHT },
      uOpacity: { value: 1 },
      uDim: { value: 1 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  group.add(points);

  // 水面への映り込み: 同じ粒と同じ uniform で、暗さだけ変えたもう 1 つの Points(呼ぶ側が上下を反転して床の下へ置く)
  const mirrorMat = new THREE.ShaderMaterial({
    uniforms: { ...mat.uniforms, uDim: { value: 0.3 } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mirror = new THREE.Points(geo, mirrorMat);
  mirror.frustumCulled = false;
  mirror.visible = false;

  const rot = new THREE.Quaternion(); // 粒全体の回転(転がり + 自転を積み重ねたもの)
  let vx = 0,
    vy = 0,
    spins = 0, // なめらかにした速度(進む向きの尾の向き)
    idle = 0, // 止まっている度合い(0 = 動いている, 1 = しばらく止まっている)
    swayX = 0,
    swayY = 0;
  const _spinAxis = new THREE.Vector3();

  // vel: ワールド座標の速度(単位/秒)、fast: 0..1 の速さ、size: 奥行きによる大きさ
  function update(dt, t, velX, velY, speed, fast, size) {
    const k = Math.min(1, dt * 12);
    vx += (velX - vx) * k;
    vy += (velY - vy) * k;
    const sm = Math.hypot(vx, vy);
    const hx = sm > 0.5 ? vx / sm : 0,
      hy = sm > 0.5 ? vy / sm : 0;

    // 転がる: 回転軸は速度に垂直、角速度 = 速さ / 半径(上限あり)。止まっていてもゆっくり回る
    _axis.set(-hy, hx, 0);
    const roll = Math.min(9, sm / R) * (sm > 0.5 ? 0.8 : 0);
    if (roll > 0.01) {
      _q.setFromAxisAngle(_axis, roll * dt);
      rot.premultiply(_q);
    }
    // 止まっているときは、自転の軸と速さもゆっくりふらつく(機械のように一定に回らない)
    const target = 1 - fast;
    idle += (target - idle) * Math.min(1, dt * (target > idle ? 1.8 : 7)); // 止まって 0.5 秒ほどで効き始め、動くとすぐ消える
    _spinAxis
      .copy(UP)
      .add(_axis.set(Math.sin(t * 0.31), Math.cos(t * 0.23), Math.sin(t * 0.17)).multiplyScalar(0.5 * idle))
      .normalize();
    _q.setFromAxisAngle(_spinAxis, 0.55 * dt * (1 + 0.5 * idle * Math.sin(t * 0.5)));
    rot.premultiply(_q);

    // 漂い: 周期のちがう波を重ねて、玉の中心を R の 0.12 倍までゆらゆらずらす(煙の穴 AVOID_R からははみ出さない)
    const A = R * 0.12 * idle;
    points.position.set(
      (A / 1.6) * (Math.sin(t * 0.7) + 0.6 * Math.sin(t * 1.13 + 1)),
      (A / 1.6) * (Math.sin(t * 0.9 + 2) + 0.6 * Math.sin(t * 1.37)),
      0
    );
    const dvx = (0.7 * Math.cos(t * 0.7) + 0.678 * Math.cos(t * 1.13 + 1)) / 1.6, // 漂いの速さ(ほぼ -0.9..0.9)
      dvy = (0.9 * Math.cos(t * 0.9 + 2) + 0.822 * Math.cos(t * 1.37)) / 1.6;
    const ks = Math.min(1, dt * 6);
    swayX += (dvx - swayX) * ks;
    swayY += (dvy - swayY) * ks;
    if (++spins % 240 === 0) rot.normalize(); // 積み重ねによる誤差をならす

    const u = mat.uniforms;
    _m4.makeRotationFromQuaternion(rot);
    u.uRot.value.setFromMatrix4(_m4);
    u.uHead.value.set(hx, hy);
    u.uFast.value = fast;
    u.uIdle.value = idle;
    u.uSway.value.set(swayX, swayY);
    u.uRise.value = Math.max(0, Math.min(1, vy / 14));
    u.uT.value = t;
    u.uOpacity.value = mat.opacity;
    u.uPx.value = Math.max(0.45, Math.min(1.2, 0.55 * Math.sqrt(size))) * PR;
  }

  // ほどける度合い(0..1)と、床に押し付けられる度合い(0..1)
  const setDissolve = (k) => (mat.uniforms.uDissolve.value = k);
  const setPress = (k) => (mat.uniforms.uPress.value = k);

  function dispose() {
    geo.dispose();
    mat.dispose();
    mirrorMat.dispose();
  }

  return { group, points, mirror, update, setDissolve, setPress, dispose };
}
