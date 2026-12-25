import * as THREE from 'three';
import { FLOOR_Y } from './floor.js';

// 振りの表現: 画面いっぱいに敷きつめた粒の大地。振ると、そこが一気に隆起して山になり、ひと振りごとに波が大地を走る。
// スマホの角度で、盛り上がる場所が動く(右へ傾ければ右、奥へ倒せば奥)。地形そのものは動かず、傾けた先に隠れていた山が現れる。
// hear(sourceId, { x, y, z, roll, pitch, twist }, 場所) に、手の速度(右・上・手前が +、いちばん強い振りの長さが 1)と、
// スマホの角度(-1〜1。roll: 右が下 = +, pitch: 奥へ倒す = +, twist: 右へひねる = +)を渡す。
// 全員ぶんの盛り上がりと波を、粗い地図(MAP)にまとめてから、粒がそれを読む。人数が増えても、粒の数は変わらない。

// ---------- 調整 ----------
const PEOPLE = 64; // 同時に出せる人数
const COLS = 680,
  ROWS = 460; // 粒の数(横 × 奥行き)
const START = 0.06; // この強さから隆起する(手のぶれでは動かさない)
const GROW = 0.045; // 盛り上がる速さ(秒)
const CALM = 0.2; // 弱まったとき、低くなる速さ(秒)
const HOLD = 2.5; // 手を止めてから、山が残る秒数(この間も、傾きで動かせる)。input.js / motion.js の GLOW と合わせる
const FADE = 0.4; // そのあと沈んでいく速さ(秒)
const REMAIN = 0.28; // 手を止めているときの、山の高さの割合
const STALE = 0.2; // これだけ知らせが来なければ、手が止まったとみなす
const PUNCH = 1.5; // 振りの強さの効き方(大きいほど、弱い振りと強い振りの差が開く)
const HEIGHT = 4.6; // 山の高さ(画面の高さが 10)
const SIZE = [1.7, 3.5]; // 山の広がり(半径)[弱い, 強い]
const STRETCH = 0.35; // 振った向きへ、山が長くなる割合
const MOVE = [0.31, 2.7]; // 傾けたとき、山が動く幅 [横: 画面の幅に対する割合, 縦]
const FOLLOW = 0.07; // 傾きについていく速さ(秒)
const SPIRAL = 0.75; // ひねったとき、尾根が渦を巻く強さ
const WAVE = 0.62; // 大地を走る波の高さ
const SPEED = 13; // 波の速さ(1 秒に進む長さ)
const REACH = 4.5; // 波が届く長さ
const REST = 0.12; // 誰も振っていないときの、粒の明るさ
const GAIN = 2.5; // 隆起した所の明るさ
const HUSH = 1.5; // 描いている球のまわりで、大地が暗く沈む半径(描いた粒に場所をゆずる)
const HUSH_BACK = 2.4; // 元に戻る速さ(秒)
const LIME = 0.025; // 2 人以上のときの、山の上のライムの粒の割合
const SMALL = 0.34; // 大勢のとき、山の広がりが何倍まで小さくなるか(全員同じ)
const CROWD = 6; // 何人くらいから小さくなるか(大きいほどゆっくり)

const TOP = 5.7; // 大地の奥の端(画面の上の端は 5)
const SPAN = TOP - FLOOR_Y;
const FAR = 0.5; // 奥の端が、手前の何倍の大きさに見えるか
const DEEP = 24; // 大地の奥行き(模様の細かさに使う)
const SQUASH = 0.72; // 斜めから見ているので、丸い山は縦につぶれる
const MAP_W = 192,
  MAP_H = 96;
const STEP = 0.016; // 手の動きの記録の間隔(秒)
const STEPS = 96;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clamp01 = (k) => clamp(k, 0, 1);
const mix = (a, b, k) => a + (b - a) * k;
const ease = (dt, secs) => 1 - Math.exp(-dt / secs);
const f = (n) => n.toFixed(4); // シェーダーへは必ず小数で渡す

// 大地の場所 g = (横, 奥行き 0〜1) → 画面の場所と高さ。粒と、奥を隠す面の両方で使う
const GROUND = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uW, uPx, uLime;
  float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float noise(vec2 p) {
    vec2 i = floor(p), q = p - i, w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), w.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), w.x), w.y);
  }
  float persp(float v) { return 1.0 / (1.0 + v * ${f(1 / FAR - 1)}); }
  vec2 flatAt(vec2 g) { float c = persp(g.y); return vec2(g.x * c, ${f(FLOOR_Y)} + ${f(SPAN / (1 - FAR))} * (1.0 - c)); }
  // 動かない地形: とがった尾根が、大きいものから小さいものへ重なる
  float land(vec2 g) {
    vec2 p = vec2(g.x, g.y * ${f(DEEP)}) * 0.34 + 40.0;
    p += (vec2(noise(p * 0.8 + 7.0), noise(p * 0.8 + 19.0)) - 0.5) * 1.1;
    float sum = 0.0, amp = 0.62, keep = 1.0;
    for (int i = 0; i < 4; i++) {
      float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
      n *= n;
      sum += n * amp * keep;
      keep = clamp(n * 1.5, 0.0, 1.0);
      amp *= 0.46;
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.7;
    }
    return sum;
  }
  vec4 mapAt(vec2 at) { return texture2D(uMap, vec2(at.x / (uW * 1.1) + 0.5, (at.y - ${f(FLOOR_Y)}) / ${f(SPAN)})); }
  float heightAt(vec2 g) {
    vec4 m = mapAt(flatAt(g));
    float up = 1.9 * (1.0 - exp(-m.x / 1.9)); // 人の山が重なっても、高くなりすぎない
    float l = land(g);
    float foot = smoothstep(0.0, 0.09, g.y); // 手前の端は持ち上げない(足元に穴をあけない)
    return foot * (${f(HEIGHT)} * up * (0.16 + 1.0 * l * sqrt(l) + 0.5 * up * up * (0.35 + l)) + m.y * (0.55 + 0.6 * l) - 0.55 * m.z) + 0.1 * l;
  }
  vec2 raise(vec2 g, float h) {
    float c = persp(g.y);
    vec2 at = flatAt(g);
    at.x *= 1.0 + 0.035 * h; // 手前へ迫ってくる
    at.y += h * c;
    return at;
  }
  // 重なりの前後は、ほかの表現より奥の、ごく薄い範囲だけを使う(線や声を隠さない)
  vec4 place(vec2 at, float v, float back) {
    vec4 p = projectionMatrix * modelViewMatrix * vec4(at, 0.0, 1.0);
    p.z = 0.985 + 0.014 * v + back;
    return p;
  }
`;
const VERT = /* glsl */ `
  ${GROUND}
  attribute vec4 aSeed;
  varying float vA, vLime;
  void main() {
    vA = 0.0; vLime = 0.0;
    gl_PointSize = 1.0;
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vec2 g = vec2(position.x * uW * ${f(0.54 / FAR)}, position.y);
    float c = persp(g.y);
    if (abs(g.x * c) > uW * 0.56) return; // 画面の外の粒は、計算しない
    float h = heightAt(g);
    vec2 e = vec2(0.09, ${f(0.09 / DEEP)});
    vec2 slope = vec2(heightAt(g + vec2(e.x, 0.0)) - h, heightAt(g + vec2(0.0, e.y)) - h) / 0.09;
    vec3 n = normalize(vec3(-slope, 1.0));
    vec2 at = raise(g, h);
    vec4 m = mapAt(flatAt(g));
    float up = smoothstep(0.02, 0.5, m.x), run = min(1.0, abs(m.y) * 1.8);
    // 左上からの光。山の片側が光り、反対側は影になる
    float light = pow(max(0.0, dot(n, normalize(vec3(-0.62, 0.35, 0.62)))), 2.2);
    vA = ${f(REST)} * (0.45 + 1.1 * light) * (1.0 - 0.92 * m.z) + (${f(GAIN)} * up * (0.03 + 0.72 * light + 0.3 * smoothstep(1.5, 4.5, h)) + 0.3 * run * light) * (1.0 - 0.5 * m.z);
    vA *= (0.55 + 0.9 * aSeed.x) * mix(1.0, 0.62, g.y);
    vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.25)}, at.y);
    vLime = step(1.0 - ${f(LIME)}, aSeed.y) * uLime * up;
    float size = uPx * 0.0235 * c * (0.85 + 0.3 * aSeed.z + 0.16 * h);
    gl_PointSize = max(1.0, size);
    vA *= min(1.0, size * size);
    gl_Position = place(at, g.y, 0.0);
  }
`;
const FRAG = /* glsl */ `
  varying float vA, vLime;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = vA * (1.0 - smoothstep(0.6, 1.0, d));
    if (a < 0.003) discard;
    gl_FragColor = vec4(min(mix(vec3(0.95), vec3(0.72, 1.5, 0.02), vLime) * a, 0.92), 1.0);
    #include <colorspace_fragment>
  }
`;
// 見えない面。山の向こう側の粒を隠して、立体に見せる
const HIDE_VERT = /* glsl */ `
  ${GROUND}
  void main() {
    vec2 g = vec2(position.x * uW * ${f(0.54 / FAR)}, position.y);
    float h = heightAt(g);
    gl_Position = place(raise(g, h - 0.05), g.y, 0.00012);
  }
`;

export function createShakeField({ worldW }) {
  const map = new Float32Array(MAP_W * MAP_H * 4), // R = 盛り上がり, G = 波, B = 描いた粒にゆずる所
    half = new Uint16Array(map.length),
    mapTex = new THREE.DataTexture(half, MAP_W, MAP_H, THREE.RGBAFormat, THREE.HalfFloatType);
  mapTex.minFilter = mapTex.magFilter = THREE.LinearFilter;
  mapTex.needsUpdate = true;
  const uniforms = { uMap: { value: mapTex }, uW: { value: worldW }, uPx: { value: 200 }, uLime: { value: 0 } };

  // 粒: 奥から手前まで、1 列おきに半分ずらして敷きつめる。ほんの少しだけばらす
  const count = COLS * ROWS,
    pos = new Float32Array(count * 3),
    seed = new Float32Array(count * 4);
  for (let r = 0, i = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++, i++) {
      pos[i * 3] = ((c + (r % 2) * 0.5 + (Math.random() - 0.5) * 0.3) / COLS) * 2 - 1;
      pos[i * 3 + 1] = (r + (Math.random() - 0.5) * 0.3) / ROWS;
      for (let j = 0; j < 4; j++) seed[i * 4 + j] = Math.random();
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const points = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor })
  );
  points.renderOrder = -1; // いちばん奥

  const nx = 260,
    ny = 200,
    grid = new Float32Array((nx + 1) * (ny + 1) * 3),
    index = [];
  for (let y = 0, i = 0; y <= ny; y++)
    for (let x = 0; x <= nx; x++, i++) {
      grid[i * 3] = (x / nx) * 2 - 1;
      grid[i * 3 + 1] = y / ny;
      if (x < nx && y < ny) index.push(i, i + 1, i + nx + 1, i + 1, i + nx + 2, i + nx + 1);
    }
  const hideGeo = new THREE.BufferGeometry();
  hideGeo.setAttribute('position', new THREE.BufferAttribute(grid, 3));
  hideGeo.setIndex(index);
  const hide = new THREE.Mesh(hideGeo, new THREE.ShaderMaterial({ uniforms, vertexShader: HIDE_VERT, fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }', colorWrite: false, side: THREE.DoubleSide }));
  points.frustumCulled = hide.frustumCulled = false;
  const group = new THREE.Group();
  group.name = 'shake';
  group.add(hide, points);

  const people = new Map(); // sourceId → その人の山
  const hush = new Float32Array(MAP_W * MAP_H);
  let hushed = 0, // ゆずっている所が残っている時間
    dirty = false;

  // 山の中心。1 人なら画面の真ん中、増えたら、ほかの人から遠い所を選ぶ
  function freeSpot(taken) {
    if (!taken.length) return { x: 0, y: -0.5 };
    const many = clamp01(taken.length / 12);
    let best = null;
    for (let i = 0; i < 40; i++) {
      const x = (Math.random() - 0.5) * worldW * mix(0.6, 0.94, many),
        y = mix(mix(-1.4, -2.9, many), mix(1.4, 3.4, many), Math.random());
      let near = 8;
      for (const p of taken) near = Math.min(near, Math.hypot(p.x - x, (p.y - y) * 1.4));
      if (!best || near > best.near) best = { x, y, near };
    }
    return best;
  }

  // at = 描いている人の玉の場所。なければ、空いている所を選ぶ。taken = ほかの人がいる所
  function hear(sourceId, d, at = null, taken = []) {
    if (!Number.isFinite(d.x) || !Number.isFinite(d.y)) return; // 向きの分からない振りは、形にできない
    const z = Number.isFinite(d.z) ? d.z : 0,
      size = Math.hypot(d.x, d.y, z);
    let P = people.get(sourceId);
    if (!P) {
      if (size < START) return; // 傾けただけでは、隆起しない
      if (people.size >= PEOPLE) people.delete([...people].reduce((a, b) => (b[1].still > a[1].still ? b : a))[0]); // いちばん長く止まっている人の場所を譲ってもらう
      const spot = at ?? freeSpot([...taken, ...[...people.values()].map((o) => o.home)]);
      P = {
        home: { x: spot.x, y: spot.y },
        at: null, // いまの山の中心
        want: [0, 0, 0],
        v: [0, 0, 0],
        past: new Float32Array(STEPS * 2), // 手の速度の記録
        clock: 0,
        step: -1,
        along: [0, 0], // 最近の振りの向き(行きと帰りは、同じ向きとして数える)
        tilt: { roll: 0, pitch: 0, twist: 0 },
        angle: null,
        power: 0,
        glow: 0,
        still: 0,
        quiet: 0,
        crowd: null,
        gone: false,
      };
      people.set(sourceId, P);
    }
    const cap = 1 / Math.max(1, size); // どれだけ強く振っても、上限は全員同じ
    P.want = [d.x * cap, d.y * cap, z * cap];
    for (const key of ['roll', 'pitch', 'twist']) if (Number.isFinite(d[key])) P.tilt[key] = clamp(d[key], -1, 1);
    P.angle ??= { ...P.tilt };
    if (at) P.home = { x: at.x, y: at.y };
    if (size >= START) {
      P.still = 0;
      P.gone = false;
    }
    P.quiet = 0;
  }
  function leave(sourceId) {
    const P = people.get(sourceId);
    if (!P) return;
    P.want = [0, 0, 0];
    P.gone = true;
  }

  function advance(P, dt, moving) {
    P.quiet += dt;
    if (P.quiet > STALE) P.want = [0, 0, 0];
    const k = ease(dt, 0.02);
    for (let i = 0; i < 3; i++) P.v[i] += (P.want[i] - P.v[i]) * k;
    const [x, y, z] = P.v,
      s = clamp01(Math.hypot(x, y, z));
    P.still = Math.hypot(...P.want) < START ? P.still + dt : 0;
    P.power += (s - P.power) * ease(dt, s > P.power ? GROW : CALM);
    const on = !P.gone && P.still < HOLD;
    P.glow += ((on ? 1 : 0) - P.glow) * ease(dt, on ? GROW : FADE);
    for (const key of ['roll', 'pitch', 'twist']) P.angle[key] += (P.tilt[key] - P.angle[key]) * ease(dt, 0.04);
    const fresh = ease(dt, 0.12) * Math.min(1, s * 2);
    P.along[0] += (x * x - y * y - P.along[0]) * fresh;
    P.along[1] += (2 * x * y - P.along[1]) * fresh;
    const wantCrowd = 1 - Math.exp(-Math.max(0, moving - 1) / CROWD);
    P.crowd = P.crowd === null ? wantCrowd : P.crowd + (wantCrowd - P.crowd) * ease(dt, 0.8);
    // 角度 → 盛り上がる場所。大勢のときは、自分の場所のまわりだけを動く
    const range = mix(1, 0.22, P.crowd),
      to = {
        x: clamp(P.home.x + P.angle.roll * MOVE[0] * worldW * range, -worldW * 0.47, worldW * 0.47),
        y: clamp(P.home.y + P.angle.pitch * MOVE[1] * range, FLOOR_Y + 0.4, 3.6),
      };
    P.at ??= { ...to };
    P.at.x += (to.x - P.at.x) * ease(dt, FOLLOW);
    P.at.y += (to.y - P.at.y) * ease(dt, FOLLOW);
    P.clock += dt;
    const last = Math.floor(P.clock / STEP) + 1;
    for (let j = Math.max(0, P.step + 1, last - STEPS + 1); j <= last; j++) {
      P.past[(j % STEPS) * 2] = x;
      P.past[(j % STEPS) * 2 + 1] = y;
    }
    P.step = last - 1; // 次の目盛りは、着くまで書き直す
  }

  // その人の山と波を、地図に足す
  function stamp(P) {
    const small = mix(1, SMALL, P.crowd),
      R = mix(SIZE[0], SIZE[1], P.power) * small,
      tall = P.glow * mix(REMAIN, 1, Math.pow(Math.min(1, P.power * 1.12), PUNCH)) * mix(1, 0.62, P.crowd),
      reach = REACH * mix(1, 0.2, P.crowd),
      far = Math.max(R * 2.2, reach * 2.6),
      dx = (worldW * 1.1) / MAP_W,
      dy = SPAN / MAP_H,
      x0 = Math.max(0, Math.floor((P.at.x - far + worldW * 0.55) / dx)),
      x1 = Math.min(MAP_W - 1, Math.ceil((P.at.x + far + worldW * 0.55) / dx)),
      y0 = Math.max(0, Math.floor((P.at.y - far * SQUASH - FLOOR_Y) / dy)),
      y1 = Math.min(MAP_H - 1, Math.ceil((P.at.y + far * SQUASH - FLOOR_Y) / dy)),
      long = Math.min(1, Math.hypot(...P.along) * 2.5),
      axis = Math.atan2(P.along[1], P.along[0]) / 2,
      ax = Math.cos(axis),
      ay = Math.sin(axis),
      sx = 1 / (R * (1 + STRETCH * long)),
      sy = 1 / (R * (1 - STRETCH * 0.5 * long)),
      twist = P.angle.twist,
      now = P.clock / STEP;
    for (let j = y0; j <= y1; j++) {
      const y = (FLOOR_Y + (j + 0.5) * dy - P.at.y) / SQUASH;
      for (let i = x0; i <= x1; i++) {
        const x = (i + 0.5) * dx - worldW * 0.55 - P.at.x,
          r = Math.hypot(x, y),
          o = (j * MAP_W + i) * 4;
        if (r > far) continue;
        const u = (x * ax + y * ay) * sx,
          v = (y * ax - x * ay) * sy,
          q = u * u + v * v;
        if (q < 5) {
          let up = Math.exp(-q * 1.1);
          if (Math.abs(twist) > 0.02) up *= 1 + SPIRAL * Math.abs(twist) * Math.min(1, q * 3) * Math.sin(2 * Math.atan2(y, x) + Math.sign(twist) * (r / R) * 5);
          map[o] += tall * up;
        }
        // 波: 手が動いた側が持ち上がり、反対側が沈む。それが中心から外へ走っていく
        const back = now - r / SPEED / STEP;
        if (back > 0 && r / SPEED / STEP < STEPS - 3) {
          const n = Math.floor(back),
            m = back - n,
            a = (n % STEPS) * 2,
            b = ((n + 1) % STEPS) * 2,
            hx = P.past[a] + (P.past[b] - P.past[a]) * m,
            hy = P.past[a + 1] + (P.past[b + 1] - P.past[a + 1]) * m,
            edge = 1 - r / far;
          map[o + 1] += (WAVE * mix(1, 0.6, P.crowd) * (hx * x + hy * y) * Math.exp(-r / reach) * edge) / (r + 0.6 * small);
        }
      }
    }
  }

  // 描いている球の通った所を、しばらく静かにする
  function yieldTo(heads, dt) {
    if (heads.length) hushed = HUSH_BACK * 5;
    else hushed -= dt;
    if (hushed <= 0) return hush.fill(0);
    const keep = Math.exp(-dt / HUSH_BACK),
      dx = (worldW * 1.1) / MAP_W,
      dy = SPAN / MAP_H,
      far = HUSH * 1.9;
    for (let i = 0; i < hush.length; i++) hush[i] *= keep;
    for (const { pos } of heads) {
      const cx = (pos.x + worldW * 0.55) / dx,
        cy = (pos.y - FLOOR_Y) / dy;
      for (let j = Math.max(0, Math.floor(cy - far / dy)); j <= Math.min(MAP_H - 1, cy + far / dy); j++)
        for (let i = Math.max(0, Math.floor(cx - far / dx)); i <= Math.min(MAP_W - 1, cx + far / dx); i++) {
          const x = ((i + 0.5 - cx) * dx) / HUSH,
            y = ((j + 0.5 - cy) * dy) / HUSH,
            o = j * MAP_W + i,
            to = Math.exp(-(x * x + y * y));
          if (to > hush[o]) hush[o] += (to - hush[o]) * ease(dt, 0.08);
        }
    }
  }

  function update(dt, { pixelsPerUnit = 200, heads = [] } = {}) {
    uniforms.uPx.value = pixelsPerUnit;
    let moving = 0;
    for (const P of people.values()) if (!P.gone && P.still < HOLD) moving++;
    uniforms.uLime.value += ((moving > 1 ? 1 : 0) - uniforms.uLime.value) * ease(dt, 0.5);
    if (heads.length || hushed > 0) {
      yieldTo(heads, dt);
      dirty = true;
    }
    if (!people.size && !dirty) return; // 誰も振っていなければ、地図はそのまま(平ら)
    dirty = people.size > 0 || hushed > 0;
    map.fill(0);
    for (const [id, P] of [...people]) {
      advance(P, dt, moving);
      if (P.glow < 0.004 && (P.gone || P.still >= HOLD)) people.delete(id);
      else stamp(P);
    }
    for (let i = 0; i < map.length; i += 4) {
      half[i] = THREE.DataUtils.toHalfFloat(map[i]);
      half[i + 1] = THREE.DataUtils.toHalfFloat(map[i + 1]);
      half[i + 2] = THREE.DataUtils.toHalfFloat(hush[i / 4]);
    }
    mapTex.needsUpdate = true;
  }
  function resize(w) {
    worldW = uniforms.uW.value = w;
  }
  function clear() {
    people.clear();
    dirty = true;
  }
  return { group, hear, leave, update, resize, clear, count: () => people.size };
}
