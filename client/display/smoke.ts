import * as THREE from 'three';
import { CURL, HASH, LIT, createGrainPool, type Lights } from './grain-pool.ts';
import { DRAW_Z, FLOOR_Y, LIGHT_AT, FLOOR_SPREAD, GRAIN_AT, WORLD_H, clamp, f } from './world.ts';

// 煙の跡(参考: TouchDesigner の流体の映像)。
// 通った道から細かい粒が煙のように湧き、渦(カールノイズの流れ)に乗って広がってから、ふわっと消える。
// 加算合成なので、粒が重なった濃い所ほど明るく、雲のような立体感が出る。大胆な太さはこの煙の広がりで出す

const SIDE: [number, number] = [512, 400]; // 20 万粒。超えたら古い順に上書き
const FADE_START = 1.2; // この秒数まで、同じ光り方で光り続ける(線と同じ)
const LIFE = FADE_START + 0.6; // そこから 1 粒ごとに、この秒数でフワッと消える
const SPREAD = 1.0; // 粒ごとの寿命のずれ(秒)。雲が一斉に消えず、ばらばらに消えていく
const HEAT = 0.4; // 湧いた直後だけ明るく、この秒数で一定の光り方になる
const HOLD = 0.3; // 光り続けるときの明るさ(最小。ここに 0.3 までのばらつきが足される)
const SETTLE = 4; // 湧いてから(押されてから)動きが止まるまでの秒数
const FLOW = 1.1; // 渦の強さ(大きいほど大きく渦を巻いて広がる)
const BUOY = 1.2; // 煙の浮力(粒ごとの buoy を掛ける)
const SIZE = 1; // 粒の大きさ(px。描画解像度 1 倍のとき)
const COPIES = 6, // 1 粒を、少しずつずらして何回描くか
  MIRROR_COPIES = 2; // 映り込みでは、回数を減らして明るくする
const RECEDE = 40; // 離した煙が時間で奥へ沈みきるまでの秒数
const SINK_SIZE = 0.7,
  SINK_LIGHT = 0.4; // 沈みきった煙の大きさ・明るさ(沈む前に対する倍率)
const GLOWING = 0.06; // その人の色に光る粒の割合

// 煙をよける: 頭のまわりにある粒(自分のも他の人のも)を、中心ほど強く、やわらかく外へ押す(丸い穴や輪にならないように)。
// 押された粒は頭の動きに少し引きずられて流れ、また止まる。みんなの跡をみんなで彫り直す
const PUSH = 16; // 押す強さ(ワールド単位/秒²)
const DRAG = 2.2; // 頭の動きに引きずられる強さ
const GRACE = 0.6; // 湧いてからこの秒数は押さない(自分の煙が湧いた瞬間に飛ばないように)
const SHOCK_R = 2.8; // 床への衝撃が、煙を押し出す範囲

const MAX_HEADS = 64,
  MAX_SPLITS = 64,
  MAX_SHOCKS = 8;

const STEP = /* glsl */ `
  uniform float uDt, uNow, uTime;
  uniform int uHeadN, uSplitN, uShockN, uErase;
  uniform vec4 uHeads[${MAX_HEADS}]; // x, y, 速度 x, 速度 y
  uniform float uHeadR[${MAX_HEADS}];
  uniform vec4 uSplits[${MAX_SPLITS}]; // x, y, 進む向き x, y
  uniform vec2 uSplitK[${MAX_SPLITS}]; // 範囲, 強さ
  uniform vec2 uShocks[${MAX_SHOCKS}]; // x, 強さ
  ${HASH}
  ${CURL}
  ${GRAIN_AT}
  // extra = (最後に押された時刻), birth = (湧いた時刻, 寿命のずれ, 浮力, 落ち着いた明るさ), birth2 = (色, 持ち主 × 2 + 光る粒か)
  void advance(inout vec4 m, inout vec4 extra, vec4 birth, vec4 birth2, ivec2 cell) {
    float age = uNow - birth.x;
    if (age - birth.y > ${f(LIFE)} || (uErase > 0 && int(birth2.w + 0.5) / 2 == uErase)) {
      m = vec4(9999.0, 0.0, 0.0, 0.0);
      return;
    }
    vec2 id = vec2(cell);
    if (age > ${f(GRACE)}) {
      for (int i = 0; i < uHeadN; i++) {
        vec2 d = m.xy - uHeads[i].xy;
        float dist = length(d), R = uHeadR[i];
        if (dist >= R) continue;
        vec2 u = d / max(dist, 1e-4);
        float near = 1.0 - dist / R;
        float push = near * near * ${f(PUSH)} * uDt * (0.4 + 1.2 * hash(id + fract(uTime) * 61.0)); // 粒ごとにばらばら
        float pull = near * ${f(DRAG)} * uDt, sideways = push * (hash(id * 1.7 - fract(uTime) * 47.0) - 0.5);
        m.zw += u * push + vec2(-u.y, u.x) * sideways + (uHeads[i].zw * 0.35 - m.zw) * min(1.0, pull);
        extra.x = uNow;
      }
      // 速い玉の前と横の煙を、進む向きに垂直へ押し出す(軌跡の両側の煙がぐっと割れて広がる)
      for (int i = 0; i < uSplitN; i++) {
        vec2 d = m.xy - uSplits[i].xy, h = uSplits[i].zw, n = vec2(-h.y, h.x);
        float R = uSplitK[i].x, along = dot(d, h), across = dot(d, n);
        if (abs(across) > R || along < -R * 0.4 || along > R * 1.1) continue;
        float k = 1.0 - abs(across) / R;
        m.zw += (n * (across >= 0.0 ? 1.1 : -1.1) + h * 0.5) * k * k * uSplitK[i].y * (0.5 + 0.8 * hash(id * 2.3 + fract(uTime) * 53.0));
        extra.x = uNow;
      }
    }
    // 衝撃波: 床の近くの煙を、落ちた所から外へ押し出す
    for (int i = 0; i < uShockN; i++) {
      vec2 d = m.xy - vec2(uShocks[i].x, ${f(FLOOR_Y)});
      float dist = length(d * vec2(1.0, 1.4));
      if (dist >= ${f(SHOCK_R)} || d.y > ${f(SHOCK_R)}) continue;
      float k = 1.0 - dist / ${f(SHOCK_R)}, kick = k * k * uShocks[i].y * (2.6 + 2.0 * hash(id * 3.1 + fract(uTime) * 41.0));
      m.zw += kick * vec2(d.x >= 0.0 ? 1.0 : -1.0, 0.25 + 0.45 * hash(id * 0.7 + fract(uTime) * 37.0));
      extra.x = uNow;
    }
    float move = 1.0 - min(1.0, (uNow - extra.x) / ${f(SETTLE)}); // 時間とともに弱まる
    m.zw = m.zw * exp(-1.3 * uDt) + (curl(m.xy * 0.8, uTime * 0.25) * ${f(FLOW)} + vec2(0.0, birth.z * ${f(BUOY)})) * move * uDt;
    m.xy += m.zw * move * uDt * min(1.0, grainAt(m.y)); // 奥の煙ほど、ゆっくり動いて見える
    if (m.y < ${f(FLOOR_Y + 0.02)}) {
      // 床より下へは行かない(床の上を横へ流れる)
      m.y = ${f(FLOOR_Y + 0.02)};
      m.w = max(m.w, 0.0);
    }
  }
`;

const DRAW = /* glsl */ `
  uniform float uNow, uPx, uGain;
  uniform vec2 uPar; // 視点の揺れ
  ${HASH}
  ${LIT}
  ${LIGHT_AT}
  ${FLOOR_SPREAD}
  ${GRAIN_AT}
  const vec3 BACK = vec3(0.0075);
  void draw(vec4 m, vec4 extra, vec4 birth, vec4 birth2, int id) {
    float copy = float(gl_InstanceID), age = uNow - birth.x, old = age - birth.y, n = float(id);
    // 奥行き: 粒ごとの「手前 / 奥」の値(中央に多く、両端は少なめ)。大きさ・明るさ・視差に効く
    float depth = (hash(vec2(n * 0.37, 1.7)) + hash(vec2(n * 0.73, 9.1)) - 1.0) * 1.15;
    float cool = smoothstep(0.0, 1.0, age / ${f(HEAT)});
    bool glow = mod(birth2.w + 0.5, 2.0) >= 1.0;
    vec3 col = mix(birth2.rgb, glow ? mix(BACK, birth2.rgb, 0.45) : vec3(birth.w), cool) * lightAt(m.y);
    float sink = smoothstep(0.0, 1.0, old / ${f(RECEDE)}), fade = smoothstep(${f(FADE_START)}, ${f(LIFE)}, old);
    col *= (1.0 + depth * 0.45) * 1.3 * mix(1.0, ${f(SINK_LIGHT)}, sink) * (1.0 - fade);
    vec2 at = m.xy + depth * uPar;
    at.y += spreadAt(m.y, n);
    if (copy > 0.5) at += (fract(sin(vec2(depth * 91.7 + copy * 13.1, depth * 57.3 + copy * 7.7)) * 43758.5453) - 0.5) * 0.12;
    float spark = copy < 0.5 ? step(0.9, fract(depth * 137.0)) : 0.0; // 約 1 割は大きくきらめく粒
    float size = uPx * grainAt(m.y) * (1.0 + depth * 0.5) * (1.0 + 1.2 * spark) * mix(1.0, ${f(SINK_SIZE)}, sink) * (1.0 + 0.5 * fade);
    vCol = uGain * lit(col, at) * min(1.0, size * size) * mix(1.0, 0.3, spark); // 1 ピクセル未満の粒は、面積の分だけ暗くする
    gl_PointSize = max(size, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(at, 0.0, 1.0);
  }
`;

// 煙の持ち主(描いている人)
export interface SmokeOwner {
  owner: number; // 1 から始まる番号
  glow: THREE.Color; // 粒の光に使う色
}

export interface SmokeGrain {
  buoy?: number; // 浮力: 上へ動いて出した煙ほど、もくもくと立ち上る
  bright?: number;
  late?: number; // 寿命のずれ(秒)
}

export function createSmoke({ renderer, PR, dotTex, lights }: { renderer: THREE.WebGLRenderer; PR: number; dotTex: THREE.Texture; lights: Lights }) {
  const vec4s = (n: number) => Array.from({ length: n }, () => new THREE.Vector4()),
    vec2s = (n: number) => Array.from({ length: n }, () => new THREE.Vector2());
  const now = { value: 0 };
  const step = {
    uDt: { value: 0 },
    uNow: now,
    uTime: { value: 0 },
    uErase: { value: 0 },
    uHeadN: { value: 0 },
    uHeads: { value: vec4s(MAX_HEADS) },
    uHeadR: { value: new Float32Array(MAX_HEADS) },
    uSplitN: { value: 0 },
    uSplits: { value: vec4s(MAX_SPLITS) },
    uSplitK: { value: vec2s(MAX_SPLITS) },
    uShockN: { value: 0 },
    uShocks: { value: vec2s(MAX_SHOCKS) },
  };
  const draw = { uNow: now, uPx: { value: SIZE * PR }, uGain: { value: 1 }, uPar: { value: new THREE.Vector2() }, ...lights };
  const pool = createGrainPool({ renderer, side: SIDE, lifetime: LIFE + SPREAD + 0.1, copies: COPIES, stepUniforms: step, advance: STEP, drawUniforms: draw, draw: DRAW, dotTex });
  pool.points.name = 'smoke';
  pool.points.position.z = DRAW_Z;
  const erasing: number[] = [];
  let gain = 1,
    calm = 1;

  // 煙の濃さの、粗い地図。粒は GPU にあって CPU からは数えられないので、かき分ける音の大きさは、これで見積もる
  const CELL = 0.6,
    COLS = 64,
    ROWS = Math.ceil(WORLD_H / CELL) + 1;
  const young = new Float32Array(COLS * ROWS), // 湧いたばかり(まだ押せない)
    ripe = new Float32Array(COLS * ROWS);
  const cellAt = (x: number, y: number) => clamp(Math.floor(y / CELL + ROWS / 2), 0, ROWS - 1) * COLS + clamp(Math.floor(x / CELL + COLS / 2), 0, COLS - 1);

  function add(x: number, y: number, vx: number, vy: number, who: SmokeOwner, tint: THREE.Color, { buoy = 0.25, bright = 1, late = 0 }: SmokeGrain = {}) {
    const at = now.value,
      glow = Math.random() < GLOWING,
      color = glow ? who.glow : tint;
    pool.add({
      motion: [x, Math.max(y, FLOOR_Y + 0.02), vx, vy],
      extra: [at, 0, 0, 0],
      birth: [at, late + Math.random() * SPREAD, buoy, (HOLD + Math.random() * 0.3) * bright],
      birth2: [color.r, color.g, color.b, who.owner * 2 + (glow ? 1 : 0)],
    });
    young[cellAt(x, y)]++;
  }

  // 頭が、まわりの煙を押す(毎フレーム呼ぶ)。押した量の見積もりを返す
  function avoid(x: number, y: number, vx: number, vy: number, R: number) {
    const i = step.uHeadN.value;
    if (i >= MAX_HEADS) return 0;
    step.uHeads.value[i].set(x, y, vx, vy);
    step.uHeadR.value[i] = R;
    step.uHeadN.value++;
    let pushed = 0;
    for (let cy = y - R; cy <= y + R; cy += CELL)
      for (let cx = x - R; cx <= x + R; cx += CELL) pushed += ripe[cellAt(cx, cy)] * Math.max(0, 1 - Math.hypot(cx - x, cy - y) / R);
    return pushed;
  }
  // 進む向き (hx, hy) の左右へ、煙を割る
  function split(x: number, y: number, hx: number, hy: number, R: number, power: number) {
    const i = step.uSplitN.value;
    if (i >= MAX_SPLITS) return;
    step.uSplits.value[i].set(x, y, hx, hy);
    step.uSplitK.value[i].set(R, power);
    step.uSplitN.value++;
  }
  function shock(x: number, power: number) {
    const i = step.uShockN.value;
    if (i >= MAX_SHOCKS) return;
    step.uShocks.value[i].set(x, power);
    step.uShockN.value++;
  }

  function update(dt: number, t: number) {
    step.uDt.value = dt;
    step.uTime.value = t;
    step.uErase.value = erasing.shift() ?? 0;
    // 視点の揺れ(ゆっくり円を描く)。手前の粒ほど大きくずれて見える(奥行きがいちばん伝わる)
    draw.uPar.value.set(Math.sin(t * 0.37) * 0.32, Math.cos(t * 0.29) * 0.18);
    pool.update(dt);
    now.value += dt;
    step.uHeadN.value = step.uSplitN.value = step.uShockN.value = 0;
    const grow = Math.min(1, dt / GRACE),
      keep = Math.exp(-dt / 1.2);
    for (let i = 0; i < ripe.length; i++) {
      const n = young[i] * grow;
      young[i] -= n;
      ripe[i] = ripe[i] * keep + n;
    }
  }

  return {
    points: pool.points,
    add,
    avoid,
    split,
    shock,
    update,
    erase: (owner: number) => erasing.push(owner), // その人の煙だけを消す
    clear() {
      pool.clear();
      young.fill(0);
      ripe.fill(0);
    },
    count: pool.count,
    // 映り込みを描く間だけ、軽い描き方にする
    sketch(on: boolean) {
      const copies = on ? MIRROR_COPIES : COPIES;
      pool.setCopies(copies);
      gain = COPIES / copies;
      draw.uGain.value = gain * calm;
    },
    // 大勢のとき、煙が重なって真っ白につぶれないように、全員の煙を同じだけ暗くする(1 = そのまま)
    setCalm(k: number) {
      calm = k;
      draw.uGain.value = gain * calm;
    },
  };
}
export type Smoke = ReturnType<typeof createSmoke>;
