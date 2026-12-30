import * as THREE from 'three';
import { CURL, LIT, createGrainPool, type Lights } from './grain-pool.ts';
import { DEEP_AT, DRAW_Z, FLOOR_Y, LIGHT_AT, FLOOR_SPREAD, GRAIN_AT, WOBBLE, f } from './world.ts';

// 塵: 頭からこぼれて、太陽風に流されて曲がる尾、線から吹き出す粒、床に当たったしぶき、水の中の線から昇る泡。どれもすぐ消える

const SIDE: [number, number] = [300, 200]; // 6 万粒。超えたら古い順に上書き
const SIZE = 1.4; // 粒の大きさ(px。描画解像度 1 倍のとき)
const FAST_SPEED = 4; // 粒の速さ(ワールド単位/秒)がこれ以上なら「速い」
const SLOW_LIGHT = 1.2,
  FAST_LIGHT = 1.8; // 遅い粒は少し暗く、速い粒は明るく(1 を超えた分だけブルームで光る)
const WIND = [0.25, 0.45] as const; // 太陽風。粒は少しずつこの向きへ流され、尾が曲がる(重さのない粒だけ)
const GRAVITY = 17; // しぶきの粒にかかる重力
const BOUNCE = 0.1; // しぶきの粒が床ではね返る強さ
const SPLASH_GAIN = 1.3; // しぶきの粒の明るさ(ふつうの塵に対する倍率)
const SPLASH_DRAG = 1.15; // しぶきの粒の空気抵抗。遅くなった粒は、煙と同じ渦の流れに移っていく
const FLOW = 1.1; // 渦の強さ(smoke.ts と同じ)
const BUBBLE_RISE = 1.7; // 泡が昇る速さ(ワールド単位/秒。粒ごとに 0.3〜1 倍)
const BUBBLE_LIGHT = 1.25;
const LONGEST = 3.2; // いちばん長く生きる粒(秒)

const STEP = /* glsl */ `
  uniform float uDt, uTime;
  ${CURL}
  ${GRAIN_AT}
  // extra = (湧いてからの秒数), birth = (寿命, 重さ, きらめく粒か), birth2 = (色)
  void advance(inout vec4 m, inout vec4 extra, vec4 birth, vec4 birth2, ivec2 cell) {
    extra.x += uDt;
    if (extra.x >= birth.x) {
      m = vec4(9999.0, 0.0, 0.0, 0.0);
      return;
    }
    float g = birth.y;
    if (g < 0.0) {
      // 泡: 水の抵抗ですぐ遅くなり、ゆらゆら昇って、水面で消える
      m.zw = m.zw * exp(-4.5 * uDt) + (curl(m.xy * 1.3, uTime * 0.6) * 0.9 + vec2(0.0, -g * ${f(BUBBLE_RISE * 4.5)})) * uDt;
      m.xy += m.zw * uDt;
      // 消える高さは、粒ごとに違う(そろうと、水平な点線に見える)
      float dice = fract(sin(dot(vec2(cell), vec2(12.9898, 78.233))) * 43758.5453);
      if (m.y > ${f(FLOOR_Y - 0.03)} - 0.8 * dice) extra.x += uDt * 5.0;
      if (m.y > ${f(FLOOR_Y - 0.02)}) { m.y = 9999.0; extra.x = birth.x; }
      return;
    }
    if (g > 0.0) {
      // しぶき: 最初は重力で飛ぶ。遅くなるほど重力が抜け、煙と同じ渦の流れ・浮力に乗り移る(硬い火花が、煙へほどけていく)
      float slow = 1.0 - smoothstep(0.0, 1.0, (length(m.zw) - 0.5) / 2.6);
      vec2 flow = curl(m.xy * 0.8, uTime * 0.25) * ${f(FLOW * 1.8)};
      m.zw = m.zw * exp(-${f(SPLASH_DRAG)} * uDt) + (flow + vec2(0.0, 0.5)) * slow * uDt;
      m.w -= ${f(GRAVITY)} * g * (1.0 - 0.88 * slow) * uDt;
    } else m.zw = m.zw * exp(-1.6 * uDt) + vec2(${f(WIND[0])}, ${f(WIND[1])}) * uDt;
    m.xy += m.zw * uDt * min(1.0, grainAt(m.y)); // 奥の粒ほど、ゆっくり動いて見える
    if (m.y < ${f(FLOOR_Y)}) {
      // 床: しぶきは弱くはね返って、床の上を横へ滑る。ふつうの塵は床の上にとどまる
      m.y = ${f(FLOOR_Y)};
      if (g > 0.0) m.zw = vec2(m.z * exp(-2.5 * uDt), m.w < -0.7 ? -m.w * ${f(BOUNCE)} : 0.0);
      else m.w = max(m.w, 0.0);
    }
  }
`;

const DRAW = /* glsl */ `
  uniform float uPx, uFlip, uTime;
  ${LIT}
  ${WOBBLE}
  ${DEEP_AT}
  ${LIGHT_AT}
  ${FLOOR_SPREAD}
  ${GRAIN_AT}
  void draw(vec4 m, vec4 extra, vec4 birth, vec4 birth2, int id) {
    float left = max(0.0, 1.0 - extra.x / birth.x), g = birth.y, spark = birth.z;
    if (g < 0.0) {
      // 泡は、水に映る姿には入れない(水の中にあるので)
      if (uFlip > 0.5) return;
      float size = uPx * mix(0.7, 1.5, fract(float(id) * 0.618));
      vCol = birth2.rgb * smoothstep(0.0, 0.08, extra.x) * left * ${f(BUBBLE_LIGHT)} * deepAt(m.y) * min(1.0, size * size);
      gl_PointSize = max(size, 1.0);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(wobble(m.xy, uTime), 0.0, 1.0);
      return;
    }
    float hot = mix(${f(SLOW_LIGHT)}, ${f(FAST_LIGHT)}, min(1.0, length(m.zw) / ${f(FAST_SPEED)}));
    float fade = g > 0.0 ? left * left * (3.0 - 2.0 * left) * ${f(SPLASH_GAIN)} : left * left; // しぶきは、なめらかに消える
    float size = uPx * (1.0 + spark) * grainAt(m.y); // きらめく粒(約 1 割)は 2 倍の大きさで、1 粒を暗くする
    vCol = lit(birth2.rgb * fade * 0.85 * hot * lightAt(m.y), m.xy) * min(1.0, size * size) * mix(1.0, 0.4, spark);
    gl_PointSize = max(size, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(m.x, m.y + spreadAt(m.y, float(id)), 0.0, 1.0);
  }
`;

const WHITE = new THREE.Color(0xf2f2f2);

export function createDust({ renderer, PR, dotTex, lights }: { renderer: THREE.WebGLRenderer; PR: number; dotTex: THREE.Texture; lights: Lights }) {
  const step = { uDt: { value: 0 }, uTime: { value: 0 } },
    uFlip = { value: 0 };
  const pool = createGrainPool({ renderer, side: SIDE, lifetime: LONGEST, stepUniforms: step, advance: STEP, drawUniforms: { uPx: { value: SIZE * PR }, uTime: step.uTime, uFlip, ...lights }, draw: DRAW, dotTex });
  pool.points.name = 'dust';
  pool.points.position.z = DRAW_Z + 0.2;
  // tint = その人の色(null = 白)。weight: 0 = ふつうの塵(太陽風で流れる), 1 = しぶき(重力で落ちる), マイナス = 水の中の泡(-1 がいちばん速く昇る)
  function add(x: number, y: number, vx: number, vy: number, life: number, tint: THREE.Color | null, weight = 0) {
    const c = tint ?? WHITE;
    pool.add({
      motion: [x, y, vx, vy],
      extra: [0, 0, 0, 0],
      birth: [Math.min(LONGEST, life), weight, Math.random() < (weight > 0 ? 0.06 : 0.1) ? 1 : 0, 0],
      birth2: [c.r, c.g, c.b, 0],
    });
  }
  function update(dt: number, t: number) {
    step.uDt.value = dt;
    step.uTime.value = t;
    pool.update(dt);
  }
  const flip = (on: boolean) => void (uFlip.value = on ? 1 : 0); // 水に映る姿を描く間
  return { points: pool.points, add, update, flip, clear: pool.clear, count: pool.count };
}
export type Dust = ReturnType<typeof createDust>;
