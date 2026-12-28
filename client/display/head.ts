import * as THREE from 'three';
import { options } from './options.ts';
import { f } from './world.ts';

// Draw の頭: 光の先端からこぼれ続ける粒。決まった形(球や殻)は持たない。
//  - 粒は先端で生まれ、少しずつ外へ散りながら、先端が「少し前に通った場所」へ遅れていき、消える
//    → 動くと、通った道に沿って後ろへなびく。曲がれば、粒も曲がって付いてくる
//  - 止まると、遅れがなくなるので、輪郭のない粒の集まりが、先端のまわりで湧いては散る
//  - 転がったり、回ったりはしない。中心が濃く、外ほどまばら
// 数千粒を毎フレーム動かすので、位置も明るさも頂点シェーダーで計算する(CPU は、通った場所の短い記録を渡すだけ)。

const COUNT = options.headGrains; // 1 人の粒の数。重いときは ?headn=12000 などで下げる
const CROWD = 300000; // 全員を合わせた粒の数の上限。人が多いときは、みんな同じだけ減らして、1 粒を明るくする
const PATH = 24; // 通った場所の記録の数
const PATH_TIME = 0.4; // 記録の長さ(秒)
const LAG = [0.05, 0.34]; // 粒が先端からどれだけ遅れるか(秒)。粒ごとに違う。大きいほど長くなびく
const LIFE = [0.55, 1.5]; // 粒の一生(秒)
const SPREAD = 2.3; // 散る広さ(radius に対する倍率)
const NARROW = 0.5; // 速いとき、横の広がりが細くなる割合
const SWIRL = 0.5; // 渦で流される量
const PUFFS = 0.75; // 出方のむら。大きいほど、筋やかたまりになって離れていく(0 = 均一)
const GAIN = 0.7; // 明るさ

const VERT = /* glsl */ `
  uniform vec2 uPath[${PATH}]; // 先端から見た、少し前の場所。0 = いま
  uniform vec2 uAt; // 先端の場所(渦の模様に使う)
  uniform float uFast, uT, uR, uPx, uGain;
  uniform float uDissolve, uPress; // ほどける(0..1) / 床に押し付けられる(0..1)
  uniform vec3 uColor;
  attribute vec4 aSeed;
  varying vec3 vCol;
  vec2 pathAt(float k) {
    float w = clamp(k, 0.0, 1.0) * ${f(PATH - 1)}, i = min(floor(w), ${f(PATH - 2)});
    return mix(uPath[int(i)], uPath[int(i) + 1], w - i);
  }
  void main() {
    float life = mix(${f(LIFE[0])}, ${f(LIFE[1])}, aSeed.x), cyc = uT / life + aSeed.y * 7.0;
    float age = fract(cyc), born = uT - age * life; // 0 = 生まれた, 1 = 消える
    vec2 luck = fract(aSeed.zw * vec2(97.3, 61.7) + floor(cyc) * vec2(0.618, 0.414)); // 生まれるたびに、別の向きと遠さ
    float ang = luck.x * 6.28318;
    vec2 dir = vec2(cos(ang), sin(ang));
    // 散り方: 中心に多く、外にまばら。生まれた時刻と向きによって、よく飛ぶ所と飛ばない所がある
    float puff = 0.5 + 0.5 * sin(born * 7.0 + 2.2 * sin(ang * 2.0 + born * 1.7) + ang);
    float far = pow(luck.y, 1.15) * mix(1.0, 0.35 + 1.3 * puff * puff, ${f(PUFFS)});
    float out1 = 1.0 - exp(-age * life * 2.6);
    vec2 p = dir * uR * (0.1 * sqrt(luck.y) + ${f(SPREAD)} * far * out1) * (1.0 - ${f(NARROW)} * uFast * (1.0 - 0.6 * age));
    // 遅れ: はじめは先端と一緒に動き、だんだん置いていかれる
    float lag = mix(${f(LAG[0])}, ${f(LAG[1])}, aSeed.z * aSeed.z) * (1.0 - exp(-age * life * 5.0));
    p += pathAt(lag / ${f(PATH_TIME)});
    // 渦。場所と時刻で決まるので、近くの粒はまとまって流れる
    vec2 w = (uAt + p) * 1.7;
    p += ${f(SWIRL)} * uR * age * vec2(sin(w.y * 1.3 + uT * 0.9) + 0.6 * sin(w.y * 2.9 - w.x * 1.1 + uT * 1.4), sin(w.x * 1.2 - uT * 0.8) + 0.6 * sin(w.x * 2.7 + w.y * 1.4 - uT * 1.2));
    p.y += 0.14 * uR * age * life;
    // 浮かんでほどける: 広がって、粒が上へ昇る
    p *= 1.0 + uDissolve * (0.6 + 0.9 * aSeed.w);
    p.y += uDissolve * uR * (0.3 + 1.4 * aSeed.z);
    // 床に押し付けられる: 底を基準に縦へ縮み、横へ広がる
    p.y = -uR + (p.y + uR) * (1.0 - 0.38 * uPress);
    p.x *= 1.0 + 0.3 * uPress;

    float b = smoothstep(0.0, 0.08, age) * pow(1.0 - age, 1.3) * mix(1.0, 0.3 + 1.4 * puff, ${f(PUFFS)}) * (1.0 - uDissolve);
    float ps = uPx * (0.75 + 0.6 * aSeed.w), spark = step(0.92, aSeed.w); // 約 1 割は、大きくきらめく粒
    ps *= (1.0 + 1.1 * spark) * (1.0 + 0.7 * uDissolve);
    gl_PointSize = max(ps, 1.0);
    vCol = uColor * b * uGain * (0.6 + 0.8 * aSeed.x) * min(1.0, ps * ps) * mix(1.0, 0.45, spark); // 1 ピクセル未満の粒は、面積の分だけ暗くする
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
  }
`;
const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity;
  varying vec3 vCol;
  void main() {
    gl_FragColor = vec4(vCol * uOpacity, texture2D(uMap, gl_PointCoord).a);
    #include <colorspace_fragment>
  }
`;

// 全員が同じ粒の種を使う(人によるちがいは作らない)。1 つを共有するので、描き始めるたびに GPU へ送り直さない
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3)); // three.js が粒の数を知るため(位置はシェーダーで決まる)
geo.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: COUNT * 4 }, Math.random), 4));
const uGain = { value: 0 };
let share = 1; // 1 人の粒の数(COUNT に対する割合)

function drawGrains(part: number) {
  const n = Math.round(COUNT * share * part);
  geo.setDrawRange(0, n);
  uGain.value = (GAIN * 26000) / n;
}
// いま描いている人数に合わせる。ゆっくり変えて、切り替わりを見せない
export function crowdHeads(people: number, dt: number) {
  const want = Math.min(1, CROWD / (COUNT * Math.max(1, people)));
  share += (want - share) * Math.min(1, dt * 6);
  drawGrains(1);
}
// 映り込みは、少ない粒を明るくして描く
export const sketchHeads = (on: boolean) => drawGrains(on ? 1 / 3 : 1);

export function createHead({ color, dotTex, PR, radius }: { color: THREE.Color; dotTex: THREE.Texture; PR: number; radius: number }) {
  const base = new THREE.Color(0xffffff).lerp(color, 0.25);
  const path = Array.from({ length: PATH }, () => new THREE.Vector2());
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: dotTex },
      uPath: { value: path },
      uAt: { value: new THREE.Vector2() },
      uFast: { value: 0 },
      uDissolve: { value: 0 },
      uPress: { value: 0 },
      uT: { value: 0 },
      uR: { value: radius },
      uPx: { value: 0.75 * PR },
      uGain,
      uColor: { value: new THREE.Vector3(base.r, base.g, base.b) },
      uOpacity: { value: 1 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;

  const past: { t: number; x: number; y: number }[] = []; // 通った場所。新しい順
  let quick = 0;
  // pos = いまの場所, fast = 0..1 の速さ, size = 奥行きによる大きさ, scale = この粒の集まりに掛かっている倍率
  function update(t: number, pos: THREE.Vector3, fast: number, size: number, scale: number) {
    past.unshift({ t, x: pos.x, y: pos.y });
    while (past.length > 2 && past[past.length - 2].t < t - PATH_TIME) past.pop();
    for (let i = 0, j = 0; i < PATH; i++) {
      const at = t - (i / (PATH - 1)) * PATH_TIME;
      while (j < past.length - 1 && past[j + 1].t > at) j++;
      const a = past[j],
        b = past[j + 1] ?? a,
        k = a.t > b.t ? Math.min(1, (a.t - at) / (a.t - b.t)) : 0;
      path[i].set((a.x + (b.x - a.x) * k - pos.x) / scale, (a.y + (b.y - a.y) * k - pos.y) / scale);
    }
    quick += (fast - quick) * 0.15;
    const u = mat.uniforms;
    u.uAt.value.set(pos.x / scale, pos.y / scale);
    u.uFast.value = quick;
    u.uT.value = t % 3600; // 大きすぎる数は、シェーダーで粗くなる
    u.uPx.value = Math.max(0.4, Math.min(1.05, 0.5 * Math.sqrt(size))) * PR;
  }

  // ほどける度合い(0..1)と、床に押し付けられる度合い(0..1)
  const setDissolve = (k: number) => (mat.uniforms.uDissolve.value = k);
  const setPress = (k: number) => (mat.uniforms.uPress.value = k);
  const setOpacity = (k: number) => (mat.uniforms.uOpacity.value = k);

  const dispose = () => mat.dispose();

  return { points, update, setDissolve, setPress, setOpacity, dispose };
}
export type Head = ReturnType<typeof createHead>;
