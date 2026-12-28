import * as THREE from 'three';
import { FLOOR_Y } from './world.ts';

// 床と水面。真横から見た世界の「下」。
//  - 床の線 : 細く光る線。玉が当たった所だけ、一瞬ぐっと深くへこんで、すぐ戻る(波は走らせない。衝撃だけ)
//  - 水面   : 上の世界をそのまま上下反転して映す鏡。玉も煙も背景の粒も、同じ粒立ちで映る(映像は stage.ts が渡す)
//  - 衝撃   : くぼみの形に合わせて映り込みがお椀のように曲がり、小さな輪がレンズのように後を追う
// 色は白だけ。映り込みは足し算で重ねるだけなので、明るさが 1 を超えて白飛びすることはない

const MAX_RIPPLES = 12;
const RIPPLE_LIFE = 3.0; // 輪が消えるまでの秒数
const RIPPLE_SPEED = 3.2; // 輪の広がる速さ(ワールド単位/秒)
const WATER_DEPTH = 4.0; // 水面の板の深さ(画面の下まで届く長さ)

const REFLECT_GAIN = 0.62; // 映り込みの明るさ
const REFLECT_BLUR = 0.22; // 深いほど縦に流れる量(線の近くはくっきり)
// くぼみ: 当たった瞬間に一気に沈み(CRATER_ATTACK 秒)、よく効いたバネで戻る。行き過ぎは 1 割ほどだけ
const CRATER_DEPTH = 2.6; // 最大の深さ(ワールド単位 × 強さ)
const CRATER_ATTACK = 0.018;
const CRATER_DECAY = 1.8,
  CRATER_OMEGA = 2.8; // 戻る速さ(減衰と角速度)。約 1.8 秒かけて落ち着く
const CRATER_W0 = 1.3,
  CRATER_W1 = 2.4; // くぼみの幅: はじめは細く鋭く、戻りながら少し広がる
const FADE_DEPTH = 2.4; // 映り込みが透明になりきる深さ
const WAVE_TOP = 0.9; // 板の上端(床の線より上)。盛り上がった水面もここまで映す

const VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vP = wp.xy;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG = /* glsl */ `
  uniform float uT, uFloor, uGain, uBlur, uHasRefl;
  uniform sampler2D uRefl;
  uniform mat4 uVP;
  uniform vec4 uRip[${MAX_RIPPLES}]; // x, 経過秒, 強さ, 形の種(0..1)
  varying vec2 vP;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec3 reflAt(vec2 w) {
    vec4 c = uVP * vec4(w, 0.0, 1.0);
    vec2 uv = c.xy * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec3(0.0);
    return texture2D(uRefl, uv).rgb;
  }
  float hash11(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
  // 粒の流れと同じ渦(grain-pool.ts の CURL と同じ式)。映り込みをゆがめるのに使う
  vec2 curlN(vec2 p, float t) {
    float a = 0.9, b = 1.7, c = 0.55;
    float dPdx = a * cos(a * p.x + t) * cos(a * p.y - 0.7 * t) + 0.5 * b * cos(b * (p.x + p.y) + 1.3 * t) - 0.8 * c * sin(c * p.x - 0.4 * t) * sin(c * p.y + 0.5 * t);
    float dPdy = -a * sin(a * p.x + t) * sin(a * p.y - 0.7 * t) + 0.5 * b * cos(b * (p.x + p.y) + 1.3 * t) + 0.8 * c * cos(c * p.x - 0.4 * t) * cos(c * p.y + 0.5 * t);
    return vec2(dPdy, -dPdx);
  }
  // 1 回の衝突が作るくぼみ(正 = 深い)。1 つのお椀ではなく、大小 6 つのくぼみが液体のように混ざり合う:
  // それぞれ位置・大きさ・深さ・遅れ・戻り方がちがい、中心は外へ流れ、半径はふくらむ。smooth max でとけて合わさる(おわん + くびれ)。
  // 縁はゆっくりうねる(低い周波数だけ。ギザギザは作らない)。seed = r.w
  float craterOne(float x, vec4 r) {
    float a = r.y, sd = r.w;
    float xw = x + 0.2 * (sin(x * 1.7 + a * 2.0 + sd * 20.0) * 0.6 + sin(x * 3.1 - a * 2.6 + sd * 50.0) * 0.4) * min(1.0, a * 3.0);
    float w0 = (${CRATER_W0.toFixed(2)} + ${(CRATER_W1 - CRATER_W0).toFixed(2)} * (1.0 - exp(-a * 4.0))) * (0.85 + 0.3 * hash11(sd * 7.1));
    float sum = 0.0, lift = 0.0;
    for (int j = 0; j < 6; j++) {
      float fj = float(j);
      float h1 = hash11(sd * 13.7 + fj * 3.1), h2 = hash11(sd * 29.3 + fj * 5.7), h3 = hash11(sd * 41.9 + fj * 7.3);
      float h4 = hash11(sd * 17.1 + fj * 2.3), h5 = hash11(sd * 53.3 + fj * 9.1), h6 = hash11(sd * 67.7 + fj * 4.9);
      float isMain = j == 0 ? 1.0 : 0.0;
      float aj = max(a - h4 * 0.07 * fj, 0.0);
      float att = 1.0 - exp(-aj / ${CRATER_ATTACK.toFixed(3)});
      float spring = att * exp(-${CRATER_DECAY.toFixed(2)} * (0.8 + 0.5 * h6) * aj) * cos(${CRATER_OMEGA.toFixed(2)} * (0.7 + 0.7 * h5) * aj);
      float cx = r.x + (1.0 - isMain) * (h1 - 0.5) * 2.2 * w0 * (1.0 + 1.1 * (1.0 - exp(-a * 2.2)));
      float rad = w0 * mix(0.3 + 0.4 * h2, 1.0, isMain) * (1.0 + 0.5 * (1.0 - exp(-a * 3.0)));
      float q = (xw - cx) / rad;
      float dj = ${CRATER_DEPTH.toFixed(2)} * mix(0.25 + 0.35 * h3, 1.0, isMain);
      float g = exp(-q * q);
      sum += exp(4.0 * dj * max(spring, 0.0) * g) - 1.0;
      lift += dj * min(spring, 0.0) * g * 0.6; // 戻るとき、行き過ぎてやわらかく盛り上がる
    }
    return log(1.0 + sum) / 4.0 + lift;
  }
  // 水面の高さ(ワールド単位。下 = 負)
  float craterH(float x) {
    float h = 0.0;
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 r = uRip[i];
      if (r.z <= 0.0 || r.y > ${RIPPLE_LIFE.toFixed(2)}) continue;
      h -= r.z * craterOne(x, r);
    }
    return h;
  }

  void main() {
    float hx = craterH(vP.x);
    float e = 0.08;
    float slope = (craterH(vP.x + e) - craterH(vP.x - e)) / (2.0 * e);
    float surf = uFloor + hx; // いまの水面の高さ
    float dy = surf - vP.y; // 水面から下へ測った距離(下 = 正)
    float below = smoothstep(-0.004, 0.02, dy);
    float depthv = clamp(dy / ${WATER_DEPTH.toFixed(2)}, 0.0, 1.0);

    // 床の線: 細い芯。くぼみのふち(急な所)は、太く明るくなる
    float steep = smoothstep(0.1, 1.2, abs(slope));
    float line = exp(-pow(dy / (0.007 * (1.0 + 1.2 * steep)), 2.0)) * (0.55 + 0.45 * steep);
    // 水面のふち: 線に沿った細い光の帯(線より下だけ)。水の面そのものは透明のまま
    float body = below * 0.05 * exp(-max(dy, 0.0) / 0.07);

    // 輪: くぼみのあとを追う、小さな 1 本。映り込みをゆがめるレンズで、ほんのり光るだけ
    vec2 disp = vec2(0.0);
    float crest = 0.0, swirlE = 0.0;
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 r = uRip[i];
      if (r.z <= 0.0) continue;
      vec2 q = vec2(vP.x - r.x, max(dy, 0.0) * 3.2);
      float d = length(q) + 1e-4;
      float u = (d - r.y * ${RIPPLE_SPEED.toFixed(2)}) / 0.16;
      float g = exp(-u * u);
      float dg = -2.0 * u * g / 0.16; // 輪の断面の傾き(これが屈折になる)
      float life = 1.0 - r.y / ${RIPPLE_LIFE.toFixed(2)};
      float k = life * life * r.z;
      disp += vec2(q.x / d, 0.6 * q.y / d) * dg * k * 0.008;
      crest += g * k;
      float sx = (vP.x - r.x) / 3.2;
      swirlE += r.z * exp(-sx * sx) * exp(-r.y * 1.4) * (1.0 - exp(-r.y / 0.05));
    }
    // 映り込みを、粒と同じ渦でゆがめる(衝突の直後がいちばん強く、約 1.5 秒で静まる)
    disp += curlN(vec2(vP.x, vP.y) * 1.6, uT * 0.5) * swirlE * 0.03 * (1.0 - clamp(dy / 2.0, 0.0, 1.0));

    // 映り込み: 水面から dy 下は、水面から dy 上の世界。くぼみでは映像がお椀のように伸びて曲がる
    float fade = pow(1.0 - clamp(dy / ${FADE_DEPTH.toFixed(2)}, 0.0, 1.0), 1.5); // 手前(画面の下)ほど透明に、奥(床の線)ほど濃く
    float blur = uBlur * depthv;
    float stretch = clamp(1.0 - 0.9 * hx, 0.55, 1.9);
    // 鏡の基準は、くぼんだ水面ではなく平らな水面 uFloor。水面より下の世界(水中を進む線)は、決して映さない(ずれた複製が階段状のギザギザになるため)
    float top = uFloor + 0.01;
    vec2 base = vec2(vP.x + disp.x + slope * (0.12 + max(dy, 0.0) * 0.3), uFloor + max(uFloor - vP.y, 0.0) * stretch + disp.y);
    vec3 refl = reflAt(vec2(base.x, max(base.y, top))) * 0.5 + reflAt(vec2(base.x, max(base.y + blur, top))) * 0.25 + reflAt(vec2(base.x, max(base.y - blur, top))) * 0.25;
    refl *= uGain * fade * uHasRefl;

    // くぼみのふちがきらりと光る(細かい点だけ。にじみは作らない)
    float act = smoothstep(0.05, 0.5, abs(slope)) + smoothstep(0.05, 0.6, crest);
    float spark = step(0.965, hash(floor(vec2(vP.x * 70.0, dy * 40.0)) + floor(uT * 3.0))) * act * fade * 0.5;

    float a = line + body + below * (spark + crest * 0.06 * fade);
    gl_FragColor = vec4(vec3(a) + refl * below, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createFloor({ worldW }: { worldW: number }) {
  const rips = Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4());

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uT: { value: 0 },
      uFloor: { value: FLOOR_Y },
      uRip: { value: rips },
      uRefl: { value: null },
      uVP: { value: new THREE.Matrix4() },
      uGain: { value: REFLECT_GAIN },
      uBlur: { value: REFLECT_BLUR },
      uHasRefl: { value: 0 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.position.z = -4; // 背景の流体(-6)より手前、描いたものより奥
  mesh.frustumCulled = false;
  mesh.name = 'floor';

  function resize(w: number) {
    // 画面の幅より広く(カメラの揺れで端が見えないように)。床の少し上から、画面の下より先まで
    const h = WATER_DEPTH + WAVE_TOP;
    mesh.scale.set(w * 1.8, h, 1);
    mesh.position.set(0, FLOOR_Y + WAVE_TOP - h / 2, -4);
  }
  resize(worldW);

  // 映り込みの映像(床を隠して描いた世界)と、それを引くためのカメラ行列
  function setReflection(tex: THREE.Texture, viewProj: THREE.Matrix4) {
    mat.uniforms.uRefl.value = tex;
    mat.uniforms.uHasRefl.value = 1;
    mat.uniforms.uVP.value.copy(viewProj);
  }

  const live: { x: number; age: number; s: number; seed: number }[] = [];
  // 衝撃: 当たった所に深いくぼみと、小さな輪を 1 つ
  function ripple(x: number, strength = 1) {
    if (live.length >= MAX_RIPPLES) live.shift();
    live.push({ x, age: 0, s: Math.min(1.2, strength), seed: Math.random() });
  }
  function update(dt: number, t: number) {
    mat.uniforms.uT.value = t;
    for (let i = live.length - 1; i >= 0; i--) {
      live[i].age += dt;
      if (live[i].age >= RIPPLE_LIFE) live.splice(i, 1);
    }
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const r = live[i];
      if (r) rips[i].set(r.x, r.age, r.s, r.seed);
      else rips[i].set(0, 0, 0, 0);
    }
  }
  function clear() {
    live.length = 0;
  }
  return { mesh, resize, ripple, update, clear, setReflection };
}
export type Floor = ReturnType<typeof createFloor>;
