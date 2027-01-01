import * as THREE from 'three';
import { DENTS, DENT_LIFE, DENT_REACH, GROUND } from './ground.ts';
import { EYE, FLOOR_Y, HORIZON, PLANE, f } from './world.ts';

// 水面。岩の大地と同じ空間に、水平に広がる(線と声の足もとから、手前と奥へ)
//  - 岸    : 細く光る線。岩が水から出ている所をなぞる。振って岩が盛り上がると、岸も動く
//  - 水面  : 上の世界を映す鏡。線も声も、岩も映る(映像は stage.ts が渡す)。手前に岩があれば、その向こうに隠れる
//  - 衝撃  : 落ちた線が当たった所が、一気に沈んで谷になる(形は ground.ts の dentAt)。ふちを細い線がなぞり、向こう側の壁が見える。映り込みも、谷に沿って曲がる
// 色は白だけ。映り込みは足し算で重ねるだけなので、明るさが 1 を超えて白飛びすることはない

const RIPPLE_SPEED = 3.2; // 谷のあとを追う輪の、広がる速さ(ワールド単位/秒)
const RIPPLE_LIGHT = 0.22; // その明るさ。主役は谷なので、控えめに
const RIM = 0.8; // 谷のふちの線の明るさ
const HUSH = 0.7; // 声の波が見えている間、岸の線をどれだけ暗くするか(白い線が波の上を横切って、波の形を邪魔しないように)
const TOP = 0.9; // 水面を描く、いちばん高い所(奥の岸より少し上)
const SHORE = 0.62; // 岸の線の明るさ

const REFLECT_GAIN = 0.62; // 映り込みの明るさ
const REFLECT_BLUR = 0.22; // 深いほど縦に流れる量(足もとの近くはくっきり)
const DIVERS = 8; // 水の中にいる線のまわりで、映り込みを薄くできる数
const DIVE_HIDE = 0.8; // どれだけ薄くするか(水の中の線と、映り込みの線が、2 本に見えないように)
const FADE_DEPTH = 2.4; // 映り込みが透明になりきる深さ

const VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vP = wp.xy;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG = /* glsl */ `
  ${GROUND}
  uniform float uT, uFloor, uGain, uBlur, uHasRefl, uHasLand, uHush;
  uniform sampler2D uRefl;
  uniform mat4 uVP;
  uniform vec2 uDivers[${DIVERS}]; // x, 強さ
  uniform int uDiverN;
  varying vec2 vP;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec3 reflAt(vec2 w) {
    vec4 c = uVP * vec4(w, 0.0, 1.0);
    vec2 uv = c.xy * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec3(0.0);
    return texture2D(uRefl, uv).rgb * smoothstep(0.0, 0.14, uv.y); // 映像の端(奥の水面)で、水平に切れて見えないように溶かす
  }
  // 粒の流れと同じ渦(grain-pool.ts の CURL と同じ式)。映り込みをゆがめるのに使う
  vec2 curlN(vec2 p, float t) {
    float a = 0.9, b = 1.7, c = 0.55;
    float dPdx = a * cos(a * p.x + t) * cos(a * p.y - 0.7 * t) + 0.5 * b * cos(b * (p.x + p.y) + 1.3 * t) - 0.8 * c * sin(c * p.x - 0.4 * t) * sin(c * p.y + 0.5 * t);
    float dPdy = -a * sin(a * p.x + t) * sin(a * p.y - 0.7 * t) + 0.5 * b * cos(b * (p.x + p.y) + 1.3 * t) + 0.8 * c * cos(c * p.x - 0.4 * t) * cos(c * p.y + 0.5 * t);
    return vec2(dPdy, -dPdx);
  }
  // 岸: 大地の高さが、水面と同じになる所。手首で回っている大地では、回った先の場所を逆にたどる
  float landAt(vec2 g) {
    vec4 t = texture2D(uTurn, cell(g));
    float up = 1.0 + texture2D(uUpright, cell(g)).z;
    vec2 from = vec2(g.x - t.x, clamp(g.y - t.y * ${f(1 / PLANE)}, 0.52, 9.0));
    return heightAt(from) * up + t.z;
  }

  void main() {
    // この画面の場所に見える、水面の場所
    float s = (${f(HORIZON)} + uEye.y - vP.y) / (${f(EYE)} + uEye.y);
    float q = 1.0 / max(s, 0.05);
    vec2 g = vec2((vP.x - uEye.x) * q + uEye.x, q), at = vec2(g.x, (q - 1.0) * ${f(PLANE)});
    gl_FragDepth = 0.5 + 0.5 * depthOf(q);

    // 谷の中では、沈んだ水面の上の、見えている場所まで進む。手前のふちに隠れる所は、向こう側の壁が見える
    float hx = 0.0, e = 0.04;
    bool near = false; // 谷から遠い所は、計算しない
    for (int i = 0; i < uDentN; i++) if (abs(at.x - uDents[i].x) < ${f(DENT_REACH)} && abs(at.y) < ${f(DENT_REACH * 1.6)}) near = true;
    if (near) {
      float far = q, before = q, gap = 0.0;
      for (int i = 0; i <= 14; i++) {
        float t = q * (0.94 + 0.045 * float(i));
        vec2 p = vec2((vP.x - uEye.x) * t + uEye.x, t);
        float over = ${f(EYE)} * (1.0 - t / q) + dentAt(p); // 視線が、水面よりどれだけ上にあるか
        if (over <= 0.0) { far = i == 0 ? t : mix(before, t, gap / max(gap - over, 1e-4)); break; }
        before = t;
        gap = over;
        far = q;
      }
      q = far;
      g = vec2((vP.x - uEye.x) * q + uEye.x, q);
      at = vec2(g.x, (q - 1.0) * ${f(PLANE)});
      hx = dentAt(g);
      gl_FragDepth = 0.5 + 0.5 * depthOf(q);
    }
    float dy = uFloor - vP.y, below = max(dy, 0.0); // 足もとから下へ測った距離
    vec2 slope = near ? (hx - vec2(dentAt(g + vec2(e, 0.0)), dentAt(g + vec2(0.0, e * ${f(1 / PLANE)})))) / e : vec2(0.0);
    float steep = smoothstep(0.1, 1.2, length(slope));

    // 岸の線: どの遠さでも、同じ細さに見える
    float land = uHasLand > 0.5 ? landAt(g) : -1.0;
    float thin = max(length(vec2(dFdx(land), dFdy(land))) * 1.5, 0.0015);
    float line = exp(-pow(land / thin, 2.0)) * smoothstep(0.7, 0.2, thin);
    float body = 0.05 * exp(min(land, 0.0) / 0.05); // 岸に沿った、淡い光の帯

    // 輪: くぼみのあとを追う、細い 1 本。水面を円く広がり(遠近で、平たく見える)、映り込みをゆがめる
    vec2 disp = vec2(0.0);
    float crest = 0.0, ring = 0.0, swirlE = 0.0;
    for (int i = 0; i < uDentN; i++) {
      vec4 r = uDents[i];
      vec2 d2 = vec2(at.x - r.x, at.y);
      float d = length(d2) + 1e-4;
      float wob = 1.0 + 0.05 * sin(atan(d2.y, d2.x) * 3.0 + r.w * 40.0) + 0.03 * sin(atan(d2.y, d2.x) * 7.0 - r.w * 90.0);
      float ran = r.y * ${f(RIPPLE_SPEED)} * wob + 0.6 * (1.0 - exp(-r.y * 9.0));
      float u = (d - ran) / 0.16;
      float g1 = exp(-u * u), dg = -2.0 * u * g1 / 0.16; // 輪の断面の傾き(これが屈折になる)
      float life = 1.0 - r.y / ${f(DENT_LIFE)}, k = life * life * r.z;
      disp += vec2(d2.x / d, 0.6 * d2.y / d) * dg * k * 0.008;
      crest += g1 * k;
      float px = max(length(vec2(dFdx(d), dFdy(d))), 0.004);
      ring += k * (exp(-pow((d - ran) / (px * 1.6), 2.0)) + 0.4 * exp(-pow((d - ran * 0.62) / (px * 1.3), 2.0)));
      float sx = (at.x - r.x) / 3.2;
      swirlE += r.z * exp(-sx * sx) * exp(-r.y * 1.4) * (1.0 - exp(-r.y / 0.05));
    }
    // 映り込みを、粒と同じ渦でゆがめる(衝突の直後がいちばん強く、約 1.5 秒で静まる)
    disp += curlN(vec2(vP.x, vP.y) * 1.6, uT * 0.5) * swirlE * 0.03 * (1.0 - clamp(below / 2.0, 0.0, 1.0));

    // 映り込み: 足もとから dy 下は、足もとから dy 上の世界。くぼみでは映像がお椀のように伸びて曲がる
    float fade = pow(1.0 - clamp(below / ${f(FADE_DEPTH)}, 0.0, 1.0), 1.5) * smoothstep(-1.6, -0.6, dy); // 手前(画面の下)ほど透明に
    float blur = uBlur * clamp(below / 4.0, 0.0, 1.0);
    float stretch = clamp(1.0 + 0.9 * hx, 0.55, 1.9);
    vec2 base = vec2(vP.x + disp.x + slope.x * (0.12 + below * 0.3), uFloor + (dy > 0.0 ? dy * stretch : dy) + disp.y + 0.01 - slope.y * 0.12);
    vec3 refl = reflAt(base) * 0.5 + reflAt(vec2(base.x, base.y + blur)) * 0.25 + reflAt(vec2(base.x, base.y - blur)) * 0.25;
    float hid = 0.0;
    for (int i = 0; i < uDiverN; i++) { float dx = (vP.x - uDivers[i].x) / 0.9; hid = max(hid, uDivers[i].y * exp(-dx * dx)); }
    refl *= uGain * fade * uHasRefl * (1.0 - ${f(DIVE_HIDE)} * hid);

    // 谷のふち: 岸と同じ、細い 1 本の線
    float rimAt = hx - 0.1, fine = max(length(vec2(dFdx(hx), dFdy(hx))) * 1.4, 0.002), rim = exp(-pow(rimAt / fine, 2.0)) * smoothstep(0.6, 0.15, fine);
    refl *= 1.0 - 0.6 * steep;

    // くぼみのふちがきらりと光る(細かい点だけ。にじみは作らない)
    float act = smoothstep(0.05, 0.5, length(slope)) + smoothstep(0.05, 0.6, crest);
    float spark = step(0.965, hash(floor(vec2(vP.x * 70.0, dy * 40.0)) + floor(uT * 3.0))) * act * 0.5 * fade;
    float wet = smoothstep(0.02, -0.02, land);
    gl_FragColor = vec4(vec3(line * ${f(SHORE)} * (1.0 - ${f(HUSH)} * uHush) + (body + spark + crest * 0.03 + ring * ${f(RIPPLE_LIGHT)} + rim * ${f(RIM)}) * wet) + refl * wet, 1.0);
    #include <colorspace_fragment>
  }
`;

// land = 大地の形(shake-field.ts の uniforms)。なければ、一面の水
export function createFloor({ worldW, land }: { worldW: number; land?: Record<string, THREE.IUniform> }) {
  const own = { uDents: { value: Array.from({ length: DENTS }, () => new THREE.Vector4()) }, uDentTones: { value: Array.from({ length: DENTS }, () => new THREE.Color()) }, uDentN: { value: 0 } },
    dents = (land?.uDents ?? own.uDents) as typeof own.uDents,
    tones = (land?.uDentTones ?? own.uDentTones) as typeof own.uDentTones,
    many = land?.uDentN ?? own.uDentN; // 大地の粒と同じ谷を読む

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...(land ?? { ...own, uW: { value: worldW }, uEye: { value: new THREE.Vector2() }, uFlip: { value: 0 } }),
      uHasLand: { value: land ? 1 : 0 },
      uT: { value: 0 },
      uFloor: { value: FLOOR_Y },
      uRefl: { value: null },
      uVP: { value: new THREE.Matrix4() },
      uGain: { value: REFLECT_GAIN },
      uBlur: { value: REFLECT_BLUR },
      uHasRefl: { value: 0 },
      uDivers: { value: Array.from({ length: DIVERS }, () => new THREE.Vector2()) },
      uDiverN: { value: 0 },
      uHush: { value: 0 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true, // 手前の岩に隠れる
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.position.z = -4; // 背景の流体(-6)より手前、描いたものより奥
  mesh.frustumCulled = false;
  mesh.name = 'floor';

  function resize(w: number) {
    // 画面の幅より広く(カメラの揺れで端が見えないように)。奥の岸の向こうから、画面の下より先まで
    const h = TOP + 5.4;
    mesh.scale.set(w * 1.2, h, 1);
    mesh.position.set(0, TOP - h / 2, -4);
    if (!land) mat.uniforms.uW.value = w;
  }
  resize(worldW);

  // 映り込みの映像(床を隠して描いた世界)と、それを引くためのカメラ行列
  function setReflection(tex: THREE.Texture, viewProj: THREE.Matrix4) {
    mat.uniforms.uRefl.value = tex;
    mat.uniforms.uHasRefl.value = 1;
    mat.uniforms.uVP.value.copy(viewProj);
  }

  const live: { x: number; age: number; s: number; seed: number; tone: THREE.Color }[] = [];
  // 衝撃: 当たった所が谷になる。strength = 0〜1, tone = 落とした人の色
  function hit(x: number, strength: number, tone: THREE.Color) {
    if (live.length >= DENTS) live.shift();
    live.push({ x, age: 0, s: Math.min(1, strength), seed: Math.random(), tone });
  }
  function update(dt: number, t: number) {
    mat.uniforms.uT.value = t;
    for (let i = live.length - 1; i >= 0; i--) {
      live[i].age += dt;
      if (live[i].age >= DENT_LIFE) live.splice(i, 1);
    }
    many.value = live.length;
    live.forEach((d, i) => {
      dents.value[i].set(d.x, d.age, d.s, d.seed);
      tones.value[i].copy(d.tone);
    });
  }
  // 水の中にいる線の場所と、潜っている度合い(0〜1)
  function dive(all: { x: number; k: number }[]) {
    const some = all.slice(0, DIVERS);
    mat.uniforms.uDiverN.value = some.length;
    some.forEach((d, i) => mat.uniforms.uDivers.value[i].set(d.x, d.k));
  }
  // 声の波が見えている度合い(0〜1)
  const hush = (k: number) => void (mat.uniforms.uHush.value = k);
  function clear() {
    live.length = 0;
    many.value = 0;
  }
  return { mesh, resize, hit, dive, hush, update, clear, setReflection };
}
export type Floor = ReturnType<typeof createFloor>;
