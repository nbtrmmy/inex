import * as THREE from 'three';
import { FLOOR_Y } from './floor.js';

// 声のほとばしり。声が、粒の表現を「生み出す」(もとからある形を動かすのではない)
//  - 静かなとき : 何もない。粒は 1 つも作られない
//  - 話し始め   : 声の出た所から粒が一気に噴き出し、画面いっぱいに開く
//  - 形         : 1 つの層は、光と奥行きのある立体。ふちと裏側に陰影がつき、立体ごとゆっくり回る
//  - 話している間: 新しい層を次々に生み出す。生まれた層は、生まれた瞬間の声(高さ・音色・波形)のまま広がって消える
//                 → あとの声が、前に生んだ層を変えることはない
//  - 話すたび   : 噴き出す場所・傾き・ねじれが毎回変わる。同じ形は二度と出ない
//  - 声のあと   : その人の粒が外へ砕けて、すぐに消える
//  - 人が増える : それぞれの層が画面いっぱいに重なり、濃く、複雑になる(1 人の動きの上限は全員同じ)
// しくみ: 粒は決まった数を輪のように使い回す。層の情報は小さな 1 枚の表にあり、粒は自分の層の番号を見て場所を決める
// 色は白〜グレー。2 人以上が一緒に話しているときだけ、ライムの粒がわずかに混ざる

const COUNT = 450000; // 粒の数(全員で分け合う)
const SLOTS = 512; // 同時に覚えておける層の数

// 生み出す間隔と寿命
const EVERY = 0.4; // 話している間、次の層を生むまでの秒数
const EVERY_MIN = 0.16; // 音が急に変わったときでも、これより短い間隔では生まない
const EVERY_CROWD = 14; // 話す人がこの数だけ増えるごとに、1 人の間隔が EVERY ぶん長くなる
const LIFE = 1.1; // 1 つの層の寿命(秒)
const OPEN_IN = 0.05; // 画面いっぱいに開く速さの目安(秒)
const SCATTER = 0.4; // 声が止まってから、砕けて消えるまでの秒数
const HOLD = 0; // 声が途切れてから、砕け始めるまで待つ秒数
const STALE = 0.3; // この秒数、声が届かなければ止まったとみなす

// 声の高さで、生まれる層の姿が変わる。[低い声, 高い声]
const CENTER_Y = [0.1, 1.2]; // 高さ
const RADIUS = [2.6, 1.6]; // 太さ(低い = 重く太い, 高い = 細い)
const TURN = 0.5; // 生まれた立体が回る速さ(ラジアン/秒)
const HIDE = 0.75; // 手前の面が、裏側をどれだけ隠すか(大きいほど立体に見える)
const WAVE = [0.9, 0.6]; // 波の大きさ
const CYCLES = [0.7, 6.5]; // 端から端までに入る波の数
const RISE = [-0.3, 0.5]; // 生まれたあと、流れていく速さ(低い = 沈む, 高い = 上へ)
const SPREAD = [0.2, 0.3]; // 生まれたあと、外へ広がり続ける速さ
const WIDTH = 0.86; // 画面の幅に対する、層の長さ
const TOP = 4.6; // この高さまでに、溶けて消える(画面の上の端)

// 話し声の高さは、送られてくる範囲(70〜1000Hz)の一部しか使わない。その範囲(約 100〜370Hz)を、見た目の端から端まで広げる
const SPEECH = [0.13, 0.62];
const OWN = 0.45; // 「その人のいつもの高さ」からの上がり下がりを、どれだけ混ぜるか
const OWN_RANGE = 0.17; // いつもの高さから、これだけ離れたら最大(約 0.65 オクターブ)
const OWN_TIME = 4; // いつもの高さを覚える時間(秒)
const PRINT = 0.5; // その人の声の波形を、どれだけ形に混ぜるか

const ALONE = 0.55; // 1 人が使える粒の割合。人が増えると全部に近づく
const CROWD = 0.3; // 人数でどれだけ早く濃くなるか
const SLIM = 0.3; // 大勢のとき、1 つの層をどこまで細くするか(霧にならず、重なりが見えるように)
const FIRST = 1.3; // 話し始めの層は、ふだんの何倍の粒を使うか
const GAIN = 2.0; // 粒の明るさ
const LIME_SHARE = 0.02; // 一緒に話しているときの、ライムの粒の割合

const TEX_W = 8; // 1 つの層の情報(4 つ組の数字 × 8)。後半の 4 つは声の波形 16 点
const clamp01 = (k) => Math.min(1, Math.max(0, k));
const mix = (a, b, k) => a + (b - a) * k;
const f = (n) => n.toFixed(4); // シェーダーへは必ず小数で渡す(1 と書くと整数になって壊れる)
const byPitch = ([low, high]) => `mix(${f(low)}, ${f(high)}, pitch)`;

const VERT = /* glsl */ `
  attribute vec4 aSeed;
  attribute float aLayer; // 自分がいる層の通し番号
  uniform sampler2D uLayers;
  uniform float uW, uPx, uWarm;
  varying float vA, vLime;
  int row;
  float pitch, dir, phase, twist, curl, tilt, opened, slim, spin, lean, around;

  vec3 unit(vec3 v) { return v / max(length(v), 1e-4); } // 長さ 0 でも壊れない
  vec4 info(int i) { return texelFetch(uLayers, ivec2(i, row), 0); }
  float printAt(float ph) {
    float w = fract(ph) * 16.0, i = floor(w);
    int a = int(i), b = (a + 1) % 16;
    return mix(info(4 + a / 4)[a % 4], info(4 + b / 4)[b % 4], w - i);
  }
  // 生まれる形。両端の細い、ひだのある立体(中は空洞)。s = 長さ方向 0..1, v = まわり 0..1
  vec3 solid(float s, float v) {
    float a = v * 6.28318;
    float body = pow(max(sin(3.14159 * pow(s, lean)), 0.0), 0.62);
    float ph = s * ${byPitch(CYCLES)} * dir + phase + v * around;
    float w = mix(sin(ph * 6.28318), printAt(ph), ${f(PRINT)}) * ${byPitch(WAVE)} * (0.2 + 0.8 * body);
    float fold = 0.2 * sin(a * 3.0 + s * 7.0 + phase * 5.0) + 0.13 * sin(a * 5.0 - s * 11.0 + phase * 9.0) + 0.12 * sin(a * 2.0 + s * 15.0 - phase * 7.0);
    float r = slim * ${byPitch(RADIUS)} * body * (1.0 + fold) + w * mix(0.55, 1.0, slim);
    float turn = a + s * twist * 2.4 + spin;
    float x = (s - 0.5) * uW * ${f(WIDTH)} * opened;
    float bend = curl * sin(3.14159 * (s * 1.5 + phase)) + (s - 0.5) * tilt;
    return vec3(x, r * cos(turn) * 0.95 + bend, r * sin(turn));
  }
  vec3 stream(vec3 p) {
    vec3 a = sin(p.yzx * 0.9 + vec3(1.3, 4.1, 2.2) + phase);
    return a + 0.7 * sin(p.zxy * 2.1 + a * 1.4 + vec3(3.1, 0.4, 5.2));
  }

  void main() {
    vA = 0.0; vLime = 0.0;
    gl_PointSize = 1.0;
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // 使っていない粒は、画面の外
    if (uWarm > 0.5) return;
    row = int(mod(aLayer, ${f(SLOTS)}));
    vec4 a = info(0), b = info(1), c = info(2), e = info(3);
    if (aLayer < 0.0 || e.w != aLayer || a.x < 0.0) return; // 層がもう終わっている
    float age = a.x, gone = a.y, clear = a.w;
    pitch = a.z; tilt = b.z; curl = b.w;
    float sharp = c.x; opened = c.y; dir = c.z; phase = c.w; twist = e.x; slim = e.z;
    lean = 0.75 + 0.6 * fract(b.x * 7.3); // 太い所が、左寄りか右寄りか
    around = floor(fract(b.x * 13.7) * 5.0) - 2.0; // 波がまわりへ巻く数。整数なので、つなぎ目が出ない
    spin = phase * 2.0 + dir * age * ${f(TURN)}; // 形は変えず、立体ごとゆっくり回る(奥行きが分かる)

    float u = aSeed.x, v = aSeed.y;
    vec3 q = solid(u, v);
    vec3 n = unit(cross(solid(u, v + 0.012) - q, solid(u + 0.01, v) - q) * 100.0);
    vec3 rnd = fract(aSeed.wzw * vec3(91.7, 173.9, 317.3)) * 2.0 - 1.0;
    float loose = 1.0 - clear;
    vec3 born = vec3((b.x - 0.5) * uW * 0.6, b.y * 0.6, 0.0); // 噴き出す所

    q += rnd * dot(rnd, rnd) * (0.075 + 0.95 * loose * loose) * mix(0.45, 1.0, slim);
    // 噴き出し: 粒ごとに速さが違う
    float throwK = 1.0 - exp(-age / (${f(OPEN_IN)} * (0.55 + 0.9 * aSeed.z * aSeed.z) * mix(1.15, 0.8, pitch)));
    float ang = 6.28318 * fract(aSeed.w * 613.0), far = 0.5 * sqrt(-log(max(fract(aSeed.z * 431.0), 1e-3)));
    vec3 puff = vec3(cos(ang) * far * 1.6, sin(ang) * far, 0.0); // 噴き出す所は、輪郭のない丸いもや(四角く見えないように)
    vec3 p = mix(born + puff, q, throwK);
    // 生まれたあとも、外へ広がり、流れ、ほどけていく
    p = born + (p - born) * (0.92 + ${byPitch(SPREAD)} * age);
    p.y += ${byPitch(RISE)} * age;
    p += stream(p) * age * age * (0.16 + 0.3 * loose);
    // 鋭い声: ふちから飛び散る
    float spray = step(1.0 - 0.25 * sharp, aSeed.w);
    p += (n + rnd * 0.4 + vec3(0.0, 0.5 * ${byPitch(RISE)}, 0.0)) * spray * sharp * 1.8 * (1.0 - exp(-age * 3.0));
    // 声が止まった: 外へ砕ける
    float hit = 1.0 - exp(-gone / 0.13);
    p += (unit(vec3((p.xy - born.xy) * vec2(0.4, 1.0), 0.0)) + rnd * 1.1) * hit * (0.35 + 2.0 * aSeed.z * aSeed.z);

    p.y += ${byPitch(CENTER_Y)} + b.y;
    p.xy *= 1.0 + 0.045 * p.z; // 手前ほど大きい
    float edge = 1.0 - smoothstep(${f(TOP - 1.3)}, ${f(TOP)}, p.y); // 画面の上の端で切れて見えないように、溶かす

    // 光の向き + ふちの光 + 裏側は暗く。これで立体に見える
    float light = pow(max(1e-4, dot(n, normalize(vec3(-0.35, 0.75, 0.55))) * 0.5 + 0.5), 2.4);
    float rim = pow(1.0 - min(abs(n.z), 1.0), 3.0);
    float shade = (0.1 + 1.3 * light + 0.15 * rim) * mix(1.0, smoothstep(-1.1, 0.5, q.z / max(slim, 0.3)), ${f(HIDE)});
    shade = mix(shade, 0.4, 0.7 * loose);
    shade *= 0.25 + 0.75 * smoothstep(0.0, 0.1, min(u, 1.0 - u)); // とがった両端に光がたまらないように
    float k = age / ${f(LIFE)};
    shade *= mix(0.3, 1.0, throwK); // 噴き出す瞬間は粒が集まっているので、白く飛ばないように抑える
    vA = ${f(GAIN)} * shade * smoothstep(0.0, 0.03, age) * (1.0 - smoothstep(0.3, 1.0, k));
    vA *= pow(max(1.0 - gone / ${f(SCATTER)}, 0.0), 1.4);
    vA *= 1.0 - smoothstep(0.44, 0.5, abs(p.x) / uW);
    vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.6)}, p.y); // 水面へ届く前に消える
    vA *= edge * (0.5 + 0.5 * fract(aSeed.y * 19.0));
    vLime = step(1.0 - ${f(LIME_SHARE)}, fract(aSeed.z * 53.0 + aSeed.x * 7.0)) * e.y;
    float size = uPx * mix(0.0095, 0.0135, fract(aSeed.x * 29.0)); // どの粒もほぼ同じ細かさ
    gl_PointSize = max(1.0, size);
    vA = clamp(vA * min(1.0, size * size), 0.0, 3.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p.xy, 0.0, 1.0);
  }
`;
const FRAG = /* glsl */ `
  varying float vA, vLime;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = min(max(vA, 0.0), 3.0) * (1.0 - smoothstep(0.6, 1.0, d));
    gl_FragColor = vec4(mix(vec3(0.95), vec3(0.72, 1.5, 0.02), vLime) * a, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createVoiceBurst({ worldW }) {
  const table = new Float32Array(SLOTS * TEX_W * 4).fill(-1);
  const tableTex = new THREE.DataTexture(table, TEX_W, SLOTS, THREE.RGBAFormat, THREE.FloatType);
  tableTex.needsUpdate = true;
  const uniforms = { uLayers: { value: tableTex }, uW: { value: worldW }, uPx: { value: 200 }, uWarm: { value: 1 } };

  const seed = new Float32Array(COUNT * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3)); // three.js が粒の数を知るため(位置はシェーダーで決まる)
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const layerOf = new THREE.BufferAttribute(new Float32Array(COUNT).fill(-1), 1);
  layerOf.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aLayer', layerOf);
  const points = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    })
  );
  points.frustumCulled = false;
  points.name = 'voice-dust';
  const group = new THREE.Group();
  group.name = 'voice';
  group.position.z = -3.5; // 床(-4)より手前、描いたものより奥
  group.add(points);
  let warm = 3; // 開いた直後の数フレームだけ、何も出さずに描いておく(最初の一声で、シェーダーの準備を待たせない)

  // ---------- 声 ----------
  const singers = new Map();
  function hueOf(sourceId, hue) {
    if (Number.isFinite(hue)) return hue;
    let h = 0;
    for (const ch of String(sourceId)) h = (h * 31 + ch.charCodeAt(0)) % 997;
    return h / 997;
  }
  // 声の高さを、見た目の 0..1 にする: 話し声の範囲を広げ、その人のいつもの高さからの変化を混ぜる
  function feel(raw, usual) {
    const abs = clamp01((raw - SPEECH[0]) / (SPEECH[1] - SPEECH[0])),
      own = clamp01(0.5 + (raw - usual) / (2 * OWN_RANGE));
    return clamp01(0.5 + (mix(abs, own, OWN) - 0.5) * 1.3);
  }
  const between = (a, b) => a + Math.random() * (b - a);
  const either = () => (Math.random() < 0.5 ? -1 : 1);
  function hear(sourceId, d) {
    let v = singers.get(sourceId);
    if (!v) {
      if (!(d.volume > 0)) return;
      v = { hue: hueOf(sourceId, d.hue), on: false, stop: 0, quiet: 0, since: 0, usual: d.pitch ?? 0.5, raw: d.pitch ?? 0.5, clarity: 0.8, sharp: 0.4, wave: null };
      singers.set(sourceId, v);
    }
    v.quiet = 0;
    if (!(d.volume > 0)) {
      if (!v.stop) v.stop = 1e-6; // ここから HOLD 秒で砕ける
      return;
    }
    v.stop = 0;
    v.volume = clamp01(d.volume);
    v.raw = d.pitch ?? v.raw;
    v.clarity = d.clarity ?? v.clarity;
    v.sharp = d.brightness ?? v.sharp;
    v.wave = d.wave ?? v.wave;
    if (!v.on) {
      // 話し始め: 今回だけの形を決める
      v.on = true;
      v.since = Infinity;
      v.count = 0;
      v.form = { x: Math.random(), y: between(-0.7, 0.7), tilt: either() * between(0.2, 1.8), curl: either() * between(0.2, 0.8), twist: either() * between(0.4, 1.3), phase: Math.random() * 10 };
    }
  }
  // 端末が抜けたら、声が止まったのと同じ
  function leave(sourceId) {
    const v = singers.get(sourceId);
    if (v && !v.stop) v.stop = 1e-6;
  }

  // ---------- 層 ----------
  const layers = []; // 生まれた順。{ id, by, n, age, gone }
  let nextId = 0,
    head = 0, // 次に使う粒
    used = 0; // いま使っている粒(輪の、いちばん古い層から head まで)
  function emit(v, pitch, speaking, every, dt) {
    const share = mix(ALONE, 1, 1 - Math.exp(-CROWD * (speaking - 1)));
    const want = ((COUNT * share) / LIFE / speaking) * every * (v.count === 0 ? FIRST : 1);
    const n = Math.floor(Math.min(want, (COUNT - used) * 0.5));
    if (n < 200 || layers.length >= SLOTS - 1) return;
    const id = nextId;
    nextId = (nextId + 1) % (SLOTS * 16384); // 小数の精度で正しく比べられる範囲で回す
    const F = v.form,
      o = (id % SLOTS) * TEX_W * 4;
    table.set([0, 0, pitch, clamp01(v.clarity * 1.25 - 0.2)], o);
    table.set([F.x, F.y + between(-0.5, 0.5), F.tilt + between(-0.4, 0.4), F.curl + between(-0.25, 0.25)], o + 4); // 同じ声の中でも、層ごとに少しずつ違う
    table.set([clamp01(v.sharp * 1.2), 0.8 + 0.2 * Math.pow(v.volume, 0.45), v.hue * 10 % 2 < 1 ? 1 : -1, F.phase + v.count * 0.23 + between(-0.08, 0.08)], o + 8);
    table.set([F.twist, speaking > 1 ? 1 : 0, mix(1, SLIM, 1 - Math.exp(-(speaking - 1) / 6)), id], o + 12);
    for (let i = 0; i < 16; i++) table[o + 16 + i] = v.wave?.[i] ?? Math.sin((i / 16) * Math.PI * 2);
    const first = Math.min(n, COUNT - head);
    layerOf.array.fill(id, head, head + first);
    layerOf.addUpdateRange(head, first);
    if (n > first) {
      layerOf.array.fill(id, 0, n - first);
      layerOf.addUpdateRange(0, n - first);
    }
    layerOf.needsUpdate = true;
    head = (head + n) % COUNT;
    used += n;
    layers.push({ id, by: v, n, age: dt, gone: 0 }); // 生まれたフレームから、もう開き始めている
    v.count++;
    v.since = 0;
    v.lastPitch = pitch;
    v.lastVolume = v.volume;
  }

  function update(dt, t, { pixelsPerUnit = 200 } = {}) {
    // すでにある層: 年をとるだけ。形は変わらない
    for (const L of layers) {
      L.age += dt;
      if (L.gone > 0) L.gone += dt;
    }
    let speaking = 0;
    for (const v of singers.values()) if (v.on) speaking++;
    const every = EVERY * (1 + (speaking - 1) / EVERY_CROWD);
    for (const [id, v] of singers) {
      v.quiet += dt;
      if (v.quiet > STALE && !v.stop) v.stop = 1e-6;
      if (v.stop) {
        v.stop += dt;
        if (v.on && v.stop > HOLD) {
          v.on = false;
          for (const L of layers) if (L.by === v && !L.gone) L.gone = 1e-6;
        }
        if (v.stop > 20) singers.delete(id); // しばらくは、いつもの高さを覚えておく
        continue;
      }
      v.since += dt;
      v.usual += (v.raw - v.usual) * (1 - Math.exp(-dt / OWN_TIME));
      const pitch = feel(v.raw, v.usual);
      const jump = Math.abs(pitch - v.lastPitch) > 0.14 || v.volume - v.lastVolume > 0.2; // 音が急に変わった
      if (v.since >= every || (jump && v.since >= Math.max(EVERY_MIN, every * 0.5))) emit(v, pitch, speaking, Math.min(v.since, every), dt);
      v.lastVolume = Math.min(v.lastVolume, v.volume);
    }
    // 終わった層を片づける。粒は、古い順に空いていく
    for (const L of layers) {
      const o = (L.id % SLOTS) * TEX_W * 4,
        done = L.age > LIFE || L.gone > SCATTER;
      table[o] = done ? -1 : L.age;
      table[o + 1] = L.gone;
    }
    while (layers.length && (layers[0].age > LIFE || layers[0].gone > SCATTER)) used -= layers.shift().n;
    group.visible = layers.length > 0 || warm > 0; // 声がなければ、何も描かない
    uniforms.uWarm.value = layers.length ? 0 : 1;
    if (warm > 0) warm--;
    if (layers.length) tableTex.needsUpdate = true;
    uniforms.uPx.value = pixelsPerUnit;
  }
  function resize(w) {
    uniforms.uW.value = w;
  }
  return { group, hear, leave, update, resize };
}
