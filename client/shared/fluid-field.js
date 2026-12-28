import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { FLOOR_Y } from './floor.js';
import { toneTex } from './tones.js';

// 背景の流体: GPU(GPUComputationRenderer / FBO)で 15 万粒を動かす。
//  - 粒の位置と速度はテクスチャに入っていて、フラグメントシェーダーが毎フレーム更新する
//  - 流れは 3D カールノイズ(ノイズの回転): 粒は重ならずに渦を巻き、流体のように見える
//  - 彗星の頭が近くを通ると、粒は引きずられ、押しのけられ、その人の色に光る(みんなの頭で全員が同じ流体をかき混ぜる)
//  - 声が大きいほど流れが速く、細かく乱れる。シェイクで粒がはじけ飛ぶ
// 描いた跡(煙)や彗星とは独立した「みんなで共有する空気」。スマホでは使わない(画面だけの表現)

const SIDE = 640; // 粒は SIDE × SIDE 個(640 → 409,600 個。重ければ 512 / 384 / 256)
const MAX_HEADS = 64;
const CURL_FREQ = 0.32; // 渦の細かさ(大きいほど細かい渦)
const CURL_SPEED = 0.18; // 流れの速さ(ワールド単位/秒)
const CURL_DRIFT = 0.07; // 流れの模様が変わっていく速さ
const VOICE_TURB = 2.2; // 声が最大のとき、流れが何倍速くなるか(さらに細かい渦も混ざる)
const HEAD_R = [0.7, 2.0]; // 頭が巻き込む半径(止まっている → 速い)
const HEAD_PULL = 9; // 頭の動きに引きずられる強さ
const HEAD_PUSH = 0.55; // 頭から外へ押される強さ
const ENERGY_DECAY = 1.0; // 触れて光った粒が元に戻る速さ(小さいほど長く光る)
const BASE_LIGHT = 0.08; // 何もないときの粒の明るさ(15 万粒が加算されるので、ごく暗く)
const FLOW_LIGHT = 0.015; // 速く流れている粒ほど明るくなる量
const TONE_GLOW = 1.3; // 触れた粒の、その人の色の強さ
const POINT_PX = 0.7; // 粒の大きさ(px)
const LIFE = [4, 9]; // 粒の寿命(秒)。尽きたら別の場所に湧き直して、密度をならす
const WORLD_H = 10;

const HASH = /* glsl */ `
  float hash12(vec2 p){
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
`;

const NOISE = /* glsl */ `
  // 3D simplex noise (Ian McEwan, Ashima Arts / MIT)
  vec3 mod289(vec3 x){ return x - floor(x * (1.0/289.0)) * 289.0; }
  vec4 mod289(vec4 x){ return x - floor(x * (1.0/289.0)) * 289.0; }
  vec4 permute(vec4 x){ return mod289(((x*34.0)+1.0)*x); }
  vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
  float snoise(vec3 v){
    const vec2 C = vec2(1.0/6.0, 1.0/3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289(i);
    vec4 p = permute(permute(permute(
              i.z + vec4(0.0, i1.z, i2.z, 1.0))
            + i.y + vec4(0.0, i1.y, i2.y, 1.0))
            + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0)*2.0 + 1.0;
    vec4 s1 = floor(b1)*2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
  }
  // カールノイズ: 3 つのノイズを「ベクトルポテンシャル」にして、その回転を取る(発散がゼロ = 粒が溜まらず渦を巻く)
  vec3 curlNoise(vec3 p){
    const float e = 0.12;
    const vec3 O1 = vec3(31.4, 17.7, 5.3), O2 = vec3(-12.9, 43.1, 27.6);
    float dAy = snoise(p + vec3(0.0, e, 0.0)) - snoise(p - vec3(0.0, e, 0.0));
    float dAz = snoise(p + vec3(0.0, 0.0, e)) - snoise(p - vec3(0.0, 0.0, e));
    float dBx = snoise(p + O1 + vec3(e, 0.0, 0.0)) - snoise(p + O1 - vec3(e, 0.0, 0.0));
    float dBz = snoise(p + O1 + vec3(0.0, 0.0, e)) - snoise(p + O1 - vec3(0.0, 0.0, e));
    float dCx = snoise(p + O2 + vec3(e, 0.0, 0.0)) - snoise(p + O2 - vec3(e, 0.0, 0.0));
    float dCy = snoise(p + O2 + vec3(0.0, e, 0.0)) - snoise(p + O2 - vec3(0.0, e, 0.0));
    return vec3(dCy - dBz, dAz - dCx, dBx - dAy) / (2.0 * e);
  }
`;

const VELOCITY = /* glsl */ `
  uniform float uDt, uTime, uVoice, uShake;
  uniform int uHeadCount;
  uniform vec4 uHead[${MAX_HEADS}]; // x, y, 速度 x, 速度 y
  uniform float uTone[${MAX_HEADS}]; // その頭の色の番号
  const float CURL_FREQ = ${CURL_FREQ.toFixed(3)}, CURL_SPEED = ${CURL_SPEED.toFixed(3)}, CURL_DRIFT = ${CURL_DRIFT.toFixed(3)};
  const float VOICE_TURB = ${VOICE_TURB.toFixed(3)}, ENERGY_DECAY = ${ENERGY_DECAY.toFixed(3)};
  const float R_LO = ${HEAD_R[0].toFixed(3)}, R_HI = ${HEAD_R[1].toFixed(3)}, PULL = ${HEAD_PULL.toFixed(3)}, PUSH = ${HEAD_PUSH.toFixed(3)};
  ${HASH}
  ${NOISE}
  void main(){
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 pos = texture2D(texturePosition, uv);
    vec4 vel = texture2D(textureVelocity, uv);

    // 流れ: 3D カールノイズ(z と時間で模様がゆっくり変わる)。声が大きいと速く、細かい渦も混ざる
    vec3 q = vec3(pos.xy * CURL_FREQ, pos.z * 0.6 + uTime * CURL_DRIFT);
    vec3 flow = curlNoise(q);
    if (uVoice > 0.02) flow += curlNoise(q * 2.3 + vec3(7.1, 3.3, uTime * 0.2)) * 0.45 * min(uVoice, 1.0);
    vec3 target = flow * CURL_SPEED * (1.0 + min(uVoice, 1.5) * VOICE_TURB);
    target.z *= 0.35;
    vel.xyz += (target - vel.xyz) * min(1.0, uDt * 2.0);

    // 彗星の頭: 近くの粒は頭の動きに引きずられ、外へ押され、光る
    // vel.w = 色の番号(整数の部分)+ 光の強さ(小数の部分)
    float tone = floor(vel.w), energy = fract(vel.w) * exp(-ENERGY_DECAY * uDt);
    // 押された粒は、円く固まって、衝撃波のように漂う。粒ごとに少しだけばらして、硬い輪郭(球のふち)には見えないようにする
    float own = 0.8 + 0.4 * hash12(uv * 67.9), wide = 0.94 + 0.12 * hash12(uv * 29.3);
    for (int i = 0; i < ${MAX_HEADS}; i++) {
      if (i >= uHeadCount) break;
      vec4 h = uHead[i];
      float sp = length(h.zw);
      float k = clamp(sp / 30.0, 0.0, 1.0);
      float R = mix(R_LO, R_HI, k) * wide;
      vec2 d = pos.xy - h.xy;
      float d2 = dot(d, d);
      if (d2 > R * R) continue;
      float dist = sqrt(d2) + 1e-4;
      float f = 1.0 - dist / R;
      f *= f;
      vel.xy += (h.zw * 0.6 - vel.xy) * min(1.0, uDt * PULL * own) * f;
      vel.xy += (d / dist) * (0.8 + sp) * f * uDt * PUSH * 4.0 * own;
      if (f > energy) { energy = f; tone = uTone[i]; }
    }

    // シェイク: 粒がはじけて、ちらちらライムに光る
    if (uShake > 0.01) {
      float s = min(uShake, 2.0);
      vec2 r = vec2(hash12(uv * 91.7 + uTime), hash12(uv * 47.3 - uTime)) - 0.5;
      vel.xy += r * s * 30.0 * uDt;
      energy = max(energy, step(0.94, hash12(uv * 13.1 + floor(uTime * 12.0))) * min(0.5, s * 0.3));
    }
    gl_FragColor = vec4(vel.xyz, tone + min(energy, 0.998));
  }
`;

const POSITION = /* glsl */ `
  uniform float uDt, uTime;
  uniform vec2 uHalf; // 粒が居ていい範囲(半分の幅と高さ)
  ${HASH}
  void main(){
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 pos = texture2D(texturePosition, uv);
    vec4 vel = texture2D(textureVelocity, uv);
    pos.xyz += vel.xyz * uDt;
    pos.w -= uDt;
    // z(手前 / 奥)は -1..1 の中に収める
    if (abs(pos.z) > 1.0) pos.z = sign(pos.z) * 2.0 - pos.z;
    // 寿命が尽きるか、範囲の外へ出たら、別の場所に湧き直す(密度がかたよらない)
    if (pos.w <= 0.0 || abs(pos.x) > uHalf.x || abs(pos.y) > uHalf.y) {
      vec2 s = vec2(hash12(uv * 311.7 + uTime), hash12(uv * 173.1 - uTime));
      float zr = hash12(uv * 59.3 + uTime * 1.7);
      pos.xyz = vec3((s.x * 2.0 - 1.0) * uHalf.x, (s.y * 2.0 - 1.0) * uHalf.y, zr * 2.0 - 1.0);
      pos.w = ${LIFE[0].toFixed(1)} + hash12(uv * 7.7) * ${(LIFE[1] - LIFE[0]).toFixed(1)};
    }
    gl_FragColor = pos;
  }
`;

const RENDER_VERT = /* glsl */ `
  attribute vec2 reference;
  uniform sampler2D tPos, tVel, uTones;
  uniform float uPx, uTime, uIdle;
  varying float vLight, vEnergy;
  varying vec3 vTone;
  float hashr(vec2 p){
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  void main(){
    vec4 p = texture2D(tPos, reference);
    vec4 v = texture2D(tVel, reference);
    vTone = texelFetch(uTones, ivec2(int(v.w), 0), 0).rgb;
    v.w = fract(v.w);
    // 手前(z が大きい・画面の下)ほど大きく明るい。奥は小さく暗い
    float nearZ = 0.5 + 0.5 * p.z;
    float nearY = clamp(0.5 - p.y / ${WORLD_H.toFixed(1)}, 0.0, 1.0);
    float near = mix(nearZ, nearY, 0.5);
    // 湧いた直後と寿命の終わりはふわっと出入りする
    float total = ${LIFE[0].toFixed(1)} + hashr(reference * 7.7) * ${(LIFE[1] - LIFE[0]).toFixed(1)};
    float fade = clamp(min(p.w, total - p.w), 0.0, 1.0);
    float tw = 0.75 + 0.25 * sin(uTime * (1.0 + hashr(reference) * 2.0) + hashr(reference * 3.1) * 40.0);
    float speed = length(v.xy);
    vLight = (mix(0.25, 1.0, near) * ${BASE_LIGHT.toFixed(3)} * tw * max(uIdle, min(1.0, v.w)) + speed * ${FLOW_LIGHT.toFixed(3)}) * fade;
    vEnergy = v.w * fade;
    vec4 mv = modelViewMatrix * vec4(p.xy, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
    float ps = uPx * mix(0.55, 1.9, near) * (1.0 + v.w * 0.8);
    gl_PointSize = max(ps, 1.0);
    float dim = min(1.0, ps * ps); // 1 ピクセル未満の粒は、面積の分だけ暗くする
    vLight *= dim;
    vEnergy *= dim;
    // 床より下には流体がない(水面は floor.js が描く)
    float above = smoothstep(${FLOOR_Y.toFixed(2)} - 0.01, ${FLOOR_Y.toFixed(2)} + 0.03, p.y);
    vLight *= above;
    vEnergy *= above;
    if (vLight + vEnergy < 0.004) gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // 見えない粒は描かない
  }
`;
const RENDER_FRAG = /* glsl */ `
  uniform sampler2D map;
  varying float vLight, vEnergy;
  varying vec3 vTone;
  void main(){
    float a = texture2D(map, gl_PointCoord).a;
    vec3 col = vec3(vLight) + vTone * vEnergy * ${TONE_GLOW.toFixed(2)};
    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
  }
`;

export function createFluidField({ renderer, PR = 1, dotTex, worldW = WORLD_H, idle = 1 }) {
  const none = { points: new THREE.Object3D(), update() {}, reset() {} };
  let gpu, posVar, velVar, posInit, velInit;
  try {
    gpu = new GPUComputationRenderer(SIDE, SIDE, renderer);
    posInit = gpu.createTexture();
    velInit = gpu.createTexture();
    fillPositions(posInit.image.data, worldW);
    posVar = gpu.addVariable('texturePosition', POSITION, posInit);
    velVar = gpu.addVariable('textureVelocity', VELOCITY, velInit);
    gpu.setVariableDependencies(posVar, [posVar, velVar]);
    gpu.setVariableDependencies(velVar, [posVar, velVar]);
    Object.assign(posVar.material.uniforms, {
      uDt: { value: 0 },
      uTime: { value: 0 },
      uHalf: { value: new THREE.Vector2(worldW * 0.55, WORLD_H * 0.55) },
    });
    Object.assign(velVar.material.uniforms, {
      uDt: { value: 0 },
      uTime: { value: 0 },
      uVoice: { value: 0 },
      uShake: { value: 0 },
      uHeadCount: { value: 0 },
      uHead: { value: Array.from({ length: MAX_HEADS }, () => new THREE.Vector4()) },
      uTone: { value: new Float32Array(MAX_HEADS) },
    });
    const err = gpu.init();
    if (err) throw new Error(err);
  } catch (e) {
    console.warn('[fluid-field] GPU の計算が使えないため、背景の流体は出しません:', e);
    return none;
  }

  // 描画: 粒 1 個ごとに、位置テクスチャのどこを読むか(reference)を持たせる
  const n = SIDE * SIDE;
  const ref = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    ref[i * 2] = ((i % SIDE) + 0.5) / SIDE;
    ref[i * 2 + 1] = (Math.floor(i / SIDE) + 0.5) / SIDE;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); // 使わない(位置はテクスチャ)
  geo.setAttribute('reference', new THREE.BufferAttribute(ref, 2));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      tPos: { value: null },
      tVel: { value: null },
      map: { value: dotTex },
      uTones: { value: toneTex },
      uPx: { value: POINT_PX * PR },
      uTime: { value: 0 },
      uIdle: { value: idle }, // 0 = 球が触れて光った粒だけを見せる(振りの大地があるとき。画面を埋める粒が二重にならないように)
    },
    vertexShader: RENDER_VERT,
    fragmentShader: RENDER_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.position.z = -6; // 地形・描いたものより奥

  function fillPositions(data, w) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = (Math.random() - 0.5) * w * 1.1;
      data[i + 1] = (Math.random() - 0.5) * WORLD_H * 1.1;
      data[i + 2] = Math.random() * 2 - 1;
      data[i + 3] = Math.random() * LIFE[0]; // 寿命をずらして、いっせいに湧き直さないようにする
    }
  }

  function update(dt, t, { heads = [], voice = 0, shake = 0, worldW: w = worldW } = {}) {
    const pu = posVar.material.uniforms,
      vu = velVar.material.uniforms;
    pu.uDt.value = vu.uDt.value = dt;
    pu.uTime.value = vu.uTime.value = t;
    pu.uHalf.value.set(w * 0.55, WORLD_H * 0.55);
    vu.uVoice.value = voice;
    vu.uShake.value = shake;
    const count = Math.min(MAX_HEADS, heads.length);
    for (let i = 0; i < count; i++) {
      vu.uHead.value[i].set(heads[i].pos.x, heads[i].pos.y, heads[i].vel.x, heads[i].vel.y);
      vu.uTone.value[i] = heads[i].tone ?? 0;
    }
    vu.uHeadCount.value = count;
    gpu.compute();
    mat.uniforms.tPos.value = gpu.getCurrentRenderTarget(posVar).texture;
    mat.uniforms.tVel.value = gpu.getCurrentRenderTarget(velVar).texture;
    mat.uniforms.uTime.value = t;
  }

  // 全部消したとき: 粒を撒き直し、光を消す
  function reset(w = worldW) {
    fillPositions(posInit.image.data, w);
    posInit.needsUpdate = true;
    velInit.needsUpdate = true;
    for (const rt of [gpu.getCurrentRenderTarget(posVar), gpu.getAlternateRenderTarget(posVar)]) gpu.renderTexture(posInit, rt);
    for (const rt of [gpu.getCurrentRenderTarget(velVar), gpu.getAlternateRenderTarget(velVar)]) gpu.renderTexture(velInit, rt);
  }

  update(0.016, 0); // 最初のフレームから粒が見えるように
  return { points, update, reset };
}

// =====================================================================
// 航跡(wake): 彗星の頭と歌う口から、その人の色の粒が流れ出して、カールノイズの渦に乗る
//  - 生まれたては白く熱く、渦に流されながらその人の色に冷めて、消える(数秒)
//  - 頭の速さで量が変わる: ゆっくり → やわらかい煙、速い → 激しい奔流
//  - 残る跡(煙)とは別の「いま動いている流体」。全員の航跡が同じ渦でつながる
// =====================================================================
const W_SIDE = 768; // 589,824 粒(重ければ 640 / 512 / 384)
const W_LIFE = [1.5, 4.5]; // 粒の寿命(秒)
const W_RATE = 0.12; // 生まれる量(大きいほど多い)。頭 1 つが全力のとき、1 秒に 0.12 × 死んでいる粒の数
const W_SPEED = 1.3; // 渦に流される速さ
const W_FREQ = 0.42; // 渦の細かさ
const W_SPREAD = 0.5; // 生まれる場所の広がり(頭のまわり)
const W_KICK = 1.4; // 生まれたときに外へ飛ぶ勢い
const W_INHERIT = 0.35; // 頭の速度をどれだけ受け継ぐか
const W_PULL_R = 1.3; // 頭がまわりの航跡を引きずる半径
const W_LIGHT = 0.42; // 明るさ
const W_SIZE = 0.5; // 粒の大きさ(px)

const EMIT = /* glsl */ `
  uniform int uEmCount;
  uniform vec4 uEm[${MAX_HEADS}]; // x, y, 速度 x, 速度 y
  uniform float uEmHue[${MAX_HEADS}], uEmRate[${MAX_HEADS}];
  uniform float uRateSum;
  const float L_LO = ${W_LIFE[0].toFixed(2)}, L_HI = ${W_LIFE[1].toFixed(2)};
  float totalLife(vec2 uv){ return L_LO + hash12(uv * 7.7 + 3.1) * (L_HI - L_LO); }
  // この粒がどの発生源から生まれるか(割合は rate に比例)。位置と速度のシェーダーで同じ答えになる
  int pickEmitter(vec2 uv, float t){
    float r = hash12(uv * 57.1 + t * 0.7) * uRateSum, acc = 0.0;
    int idx = 0;
    for (int i = 0; i < ${MAX_HEADS}; i++) {
      if (i >= uEmCount) break;
      idx = i;
      acc += uEmRate[i];
      if (r <= acc) break;
    }
    return idx;
  }
`;

const W_POSITION = /* glsl */ `
  uniform float uDt, uTime, uSpawn;
  ${HASH}
  ${EMIT}
  void main(){
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 pos = texture2D(texturePosition, uv);
    vec4 vel = texture2D(textureVelocity, uv);
    if (pos.w > 0.0) {
      pos.xy += vel.xy * uDt;
      pos.w -= uDt;
    } else if (uEmCount > 0 && hash12(uv * 131.3 + uTime * 1.3) < uSpawn * uDt) {
      int i = pickEmitter(uv, uTime);
      float rate = uEmRate[i];
      vec2 j = vec2(hash12(uv * 19.1 + uTime), hash12(uv * 23.7 - uTime)) - 0.5;
      float h = hash12(uv * 83.9 + uTime * 2.1); // 前フレームからの道のりのどこかに生む → 速い頭でも途切れず、連続した筋になる
      pos.xy = uEm[i].xy - uEm[i].zw * uDt * h + j * ${W_SPREAD.toFixed(2)} * (0.5 + rate);
      pos.z = uEmHue[i]; // z には色相を入れておく(描画で色にする)
      pos.w = totalLife(uv); // 生まれたフレームは w == totalLife。速度のシェーダーがこれで誕生を知る
    }
    gl_FragColor = pos;
  }
`;

const W_VELOCITY = /* glsl */ `
  uniform float uDt, uTime, uVoice, uShake;
  ${HASH}
  ${NOISE}
  ${EMIT}
  void main(){
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 pos = texture2D(texturePosition, uv);
    vec4 vel = texture2D(textureVelocity, uv);
    if (pos.w <= 0.0) { gl_FragColor = vec4(0.0); return; }
    if (pos.w >= totalLife(uv) - 1e-4) {
      // 誕生: 頭の速度を少し受け継ぎ、外へ飛び出す
      int i = pickEmitter(uv, uTime);
      vec2 r = vec2(hash12(uv * 41.3 + uTime), hash12(uv * 29.9 - uTime)) * 2.0 - 1.0;
      vel.xy = uEm[i].zw * ${W_INHERIT.toFixed(2)} + r * ${W_KICK.toFixed(2)} * (0.4 + uEmRate[i]);
    } else {
      // 渦に乗る: 頭の勢いを残したまま、ゆっくり流れに馴染む。声が大きいほど速く、乱れる
      vec3 q = vec3(pos.xy * ${W_FREQ.toFixed(2)}, uTime * 0.12 + 11.0);
      vec3 flow = curlNoise(q);
      if (uVoice > 0.02) flow += curlNoise(q * 2.1 + vec3(5.3, 1.7, uTime * 0.3)) * 0.5 * min(uVoice, 1.0);
      vec2 target = flow.xy * ${W_SPEED.toFixed(2)} * (1.0 + min(uVoice, 1.5) * 1.2);
      vel.xy += (target - vel.xy) * min(1.0, uDt * 0.9);
      // 頭のまわりでは、頭に引きずられる(ついてくる尾のようになる)
      for (int i = 0; i < ${MAX_HEADS}; i++) {
        if (i >= uEmCount) break;
        vec2 d = pos.xy - uEm[i].xy;
        float dd = dot(d, d);
        if (dd > ${(W_PULL_R * W_PULL_R).toFixed(3)}) continue;
        float f = 1.0 - sqrt(dd) / ${W_PULL_R.toFixed(2)};
        vel.xy += (uEm[i].zw * 0.5 - vel.xy) * min(1.0, uDt * 3.0) * f * f;
      }
    }
    if (uShake > 0.01) vel.xy += (vec2(hash12(uv * 91.7 + uTime), hash12(uv * 47.3 - uTime)) - 0.5) * min(uShake, 2.0) * 30.0 * uDt;
    gl_FragColor = vec4(vel.xy, 0.0, 0.0);
  }
`;

const W_VERT = /* glsl */ `
  attribute vec2 reference;
  uniform sampler2D tPos;
  uniform float uPx;
  varying float vHue, vAge, vLight, vHot;
  float hashr(vec2 p){
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  void main(){
    vec4 p = texture2D(tPos, reference);
    if (p.w <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    float total = ${W_LIFE[0].toFixed(2)} + hashr(reference * 7.7 + 3.1) * ${(W_LIFE[1] - W_LIFE[0]).toFixed(2)};
    float age = total - p.w, k = clamp(age / total, 0.0, 1.0);
    float near = clamp(0.5 - p.y / ${WORLD_H.toFixed(1)}, 0.0, 1.0); // 手前(画面の下)ほど大きく明るい
    vHue = p.z;
    vAge = k;
    vHot = exp(-age * 2.2); // 生まれたては白く熱い
    vLight = smoothstep(0.0, 0.06, k) * pow(1.0 - k, 1.4) * mix(0.35, 1.0, near) * ${W_LIGHT.toFixed(2)};
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p.xy, 0.0, 1.0);
    float ps = uPx * mix(0.7, 1.4, near) * (1.0 + vHot * 0.3) * (1.0 - 0.45 * k);
    float spark = step(0.9, hashr(reference * 5.3)); // 約 1 割は大きくきらめく粒
    ps *= 1.0 + 1.0 * spark;
    gl_PointSize = max(ps, 1.0);
    vLight *= min(1.0, ps * ps) * mix(1.0, 0.4, spark); // 1 ピクセル未満の粒は、面積の分だけ暗くする
    vLight *= smoothstep(${FLOOR_Y.toFixed(2)} - 0.01, ${FLOOR_Y.toFixed(2)} + 0.03, p.y); // 床より下には出ない
  }
`;
const W_FRAG = /* glsl */ `
  varying float vHue, vAge, vLight, vHot;
  vec3 hsl2rgb(float h, float s, float l){
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }
  void main(){
    vec2 pc = gl_PointCoord - 0.5;
    float a = exp(-dot(pc, pc) * 24.0); // やわらかい丸(ふちが自然に消える)。隣と溶け合って煙になる
    vec3 person = pow(hsl2rgb(fract(vHue), 0.9, 0.6), vec3(2.2)); // その人の色(Color.setHSL と同じ。sRGB → 線形)
    vec3 col = mix(person, vec3(1.0), clamp(vHot * 0.9, 0.0, 1.0)) * vLight * (1.0 + vHot * 1.0);
    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
  }
`;

export function createWake({ renderer, PR = 1, dotTex }) {
  const none = { points: new THREE.Object3D(), update() {}, reset() {} };
  let gpu, posVar, velVar, posInit, velInit;
  const em = Array.from({ length: MAX_HEADS }, () => new THREE.Vector4());
  const emHue = new Array(MAX_HEADS).fill(0),
    emRate = new Array(MAX_HEADS).fill(0);
  try {
    gpu = new GPUComputationRenderer(W_SIDE, W_SIDE, renderer);
    posInit = gpu.createTexture(); // 0 のまま = 全部「死んでいる」粒(見えない)
    velInit = gpu.createTexture();
    posVar = gpu.addVariable('texturePosition', W_POSITION, posInit);
    velVar = gpu.addVariable('textureVelocity', W_VELOCITY, velInit);
    gpu.setVariableDependencies(posVar, [posVar, velVar]);
    gpu.setVariableDependencies(velVar, [posVar, velVar]);
    const shared = {
      uDt: { value: 0 },
      uTime: { value: 0 },
      uEmCount: { value: 0 },
      uEm: { value: em },
      uEmHue: { value: emHue },
      uEmRate: { value: emRate },
      uRateSum: { value: 1 },
    };
    Object.assign(posVar.material.uniforms, shared, { uSpawn: { value: 0 } });
    Object.assign(velVar.material.uniforms, shared, { uVoice: { value: 0 }, uShake: { value: 0 } });
    const err = gpu.init();
    if (err) throw new Error(err);
  } catch (e) {
    console.warn('[fluid-field] 航跡の GPU 計算が使えないため、航跡は出しません:', e);
    return none;
  }

  const n = W_SIDE * W_SIDE;
  const ref = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    ref[i * 2] = ((i % W_SIDE) + 0.5) / W_SIDE;
    ref[i * 2 + 1] = (Math.floor(i / W_SIDE) + 0.5) / W_SIDE;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('reference', new THREE.BufferAttribute(ref, 2));
  const mat = new THREE.ShaderMaterial({
    uniforms: { tPos: { value: null }, uPx: { value: W_SIZE * PR } },
    vertexShader: W_VERT,
    fragmentShader: W_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;

  // emitters: [{ x, y, vx, vy, hue, rate(0..1) }]
  function update(dt, t, { emitters = [], voice = 0, shake = 0 } = {}) {
    const count = Math.min(MAX_HEADS, emitters.length);
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const e = emitters[i];
      em[i].set(e.x, e.y, e.vx, e.vy);
      emHue[i] = e.hue;
      emRate[i] = Math.max(0.01, e.rate);
      sum += emRate[i];
    }
    const pu = posVar.material.uniforms,
      vu = velVar.material.uniforms;
    pu.uDt.value = vu.uDt.value = dt;
    pu.uTime.value = vu.uTime.value = t;
    pu.uEmCount.value = vu.uEmCount.value = count;
    pu.uRateSum.value = vu.uRateSum.value = sum || 1;
    pu.uSpawn.value = Math.min(0.9, W_RATE * sum);
    vu.uVoice.value = voice;
    vu.uShake.value = shake;
    gpu.compute();
    mat.uniforms.tPos.value = gpu.getCurrentRenderTarget(posVar).texture;
  }

  function reset() {
    for (const rt of [gpu.getCurrentRenderTarget(posVar), gpu.getAlternateRenderTarget(posVar)]) gpu.renderTexture(posInit, rt);
    for (const rt of [gpu.getCurrentRenderTarget(velVar), gpu.getAlternateRenderTarget(velVar)]) gpu.renderTexture(velInit, rt);
  }

  update(0.016, 0);
  return { points, update, reset };
}
