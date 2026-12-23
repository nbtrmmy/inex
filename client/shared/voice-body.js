import * as THREE from 'three';
import { FLOOR_Y } from './floor.js';

// 声の体。みんなの声で、宙に浮かぶ 1 つの粒のかたまりを作る(参考: design_references/voice/selected/particles.jpg)。
//  - 静かなとき : 何も出さない
//  - 話し始め   : 暗がりから塵が一気に寄ってきて、体になる
//  - 声         : 1 人の声が、体の全体を動かす(低い声 = 大きなうねり, 高い声 = 細かいさざ波)。動きの上限は全員同じ
//  - 人が増える : 大きくはならず、粒が濃く、動きが複雑になり、布のような体に近づく
//  - 声のあと   : ほどけながら奥へ流れて、塵に戻って消える
// しくみ: 全員の声を 1 枚の小さな「体の表面の地図」に足し合わせ、粒はそれを読むだけ。50 人でも GPU の重さは 1 人と同じ
// 色は白〜グレー。2 人以上が一緒に話しているときだけ、ライムの粒がわずかに混ざる

const COUNT = 450000; // 粒の数
const MAP_S = 96,
  MAP_A = 32; // 表面の地図の細かさ(長さ方向, まわり方向)

// 声の高さで、体の姿そのものが変わる。[低い声, 高い声]
const CENTER_Y = [0.3, 1.45]; // 浮かぶ高さ(低い = 水へ沈む, 高い = 舞い上がる)
const RADIUS = [3.05, 1.85]; // 体の太さ(低い = 重く太い, 高い = 細く伸びる)
const LENGTH = [0.78, 0.85]; // 体の長さ(画面の幅に対する割合)
const TILT = [-0.1, 0.09]; // 傾き(ラジアン)
const LIFT_DUST = [-1.0, 1.5]; // ほどけた粒の向き(低い = 垂れる, 高い = 上へ舞う)
const TOP = 4.35; // これより上へは行かない(画面の上で切れないように、やわらかく止める)
const TURN = 0.1; // 長い軸のまわりに、ゆっくり回る速さ

const MOVE = [1.0, 0.7]; // 声が表面を動かす大きさの上限(低い声, 高い声)
const SWAY = 0.8; // 声が体ごとうねらせる大きさの上限
const CYCLES = [0.7, 7.5]; // 体の端から端までに入る波の数(低い声, 高い声)
const FLOW = [0.3, 2.6]; // 波が体を渡る速さ(低い声, 高い声)
// 話し声の高さは、送られてくる範囲(70〜1000Hz)の一部しか使わない。その範囲(約 100〜370Hz)を、見た目の端から端まで広げる
const SPEECH = [0.13, 0.62];
const OWN = 0.45; // 「その人のいつもの高さ」からの上がり下がりを、どれだけ混ぜるか(低い声の人が声を上げても、はっきり変わる)
const OWN_RANGE = 0.17; // いつもの高さから、これだけ離れたら最大(約 0.65 オクターブ)
const OWN_TIME = 4; // いつもの高さを覚える時間(秒)
const PITCH_IN = 0.06; // 高さの変化を追いかける時間(秒)
const PRINT = 0.5; // その人の声の波形を、どれだけ形に混ぜるか
const KICK = 11; // 話し始めに、体全体がふくらむ強さ(誰でも同じ)

const LIFT = 0.45; // 小さい声の持ち上げ(小さいほど、小声でもよく動く)
const ATTACK = 30,
  RELEASE = 4.5; // 声への反応の速さ / 引く速さ(1/秒)
const STALE = 0.3; // この秒数、声が届かなければ静かになったとみなす
const SHOW_IN = 0.1; // 見え始めてから、はっきりするまでの秒数
const GATHER_IN = 0.075; // 塵が寄ってくる時間の目安(秒)
const GATHER_OUT = 1.7; // ほどける時間の目安(秒)
const AWAY = 6; // 声のあと、消えきるまでの秒数
const CROWD = 0.26; // 人数でどれだけ早く濃くなるか(1 人で約 0.23, 8 人で約 0.88)

const GAIN = 1.05; // 粒の明るさ
const THREADS = 190; // ほどけた粒が作る、糸の本数
const THREAD_LEN = 3.8; // 糸の長さの上限(ワールド単位)
const LIME_SHARE = 0.02; // 一緒に話しているときの、ライムの粒の割合

const clamp01 = (k) => Math.min(1, Math.max(0, k));
const mix = (a, b, k) => a + (b - a) * k;
const f = (n) => n.toFixed(4); // シェーダーへは必ず小数で渡す(1 と書くと整数になって壊れる)

const byPitch = ([low, high]) => `mix(${f(low)}, ${f(high)}, uPitch)`; // シェーダーで、声の高さに応じて混ぜる

const VERT = /* glsl */ `
  attribute vec2 aAt;    // 体の表面の場所(長さ 0..1, まわり 0..1)
  attribute vec4 aSeed;
  uniform sampler2D uMap;
  uniform float uT, uW, uPx, uShow, uGather, uAway, uDense, uRough, uSharp, uSwell, uTogether, uPitch;
  varying float vA, vLime;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec2 cell(vec2 i) {
    return texture2D(uMap, (vec2(clamp(i.x, 0.0, ${f(MAP_S - 1)}), mod(i.y, ${f(MAP_A)})) + 0.5) / vec2(${f(MAP_S)}, ${f(MAP_A)})).xy;
  }
  // x = 表面の動き, y = 体ごとのうねり
  vec2 voiceAt(vec2 at) {
    vec2 g = vec2(at.x * ${f(MAP_S - 1)}, at.y * ${f(MAP_A)}), i = floor(g), k = fract(g);
    k = k * k * (3.0 - 2.0 * k);
    return mix(mix(cell(i), cell(i + vec2(1.0, 0.0)), k.x), mix(cell(i + vec2(0.0, 1.0)), cell(i + vec2(1.0, 1.0)), k.x), k.y);
  }
  // 体の表面。両端の細い筒に、布のようなひだをつけ、声で動かす
  vec3 surface(vec2 at) {
    float s = at.x, a = at.y * 6.28318;
    vec2 v = voiceAt(at);
    float body = pow(max(sin(3.14159 * pow(s, 0.85)), 0.0), 0.62);
    float fold = 0.17 * sin(a * 3.0 + s * 7.0 + uT * 0.22) + 0.12 * sin(a * 5.0 - s * 11.0 - uT * 0.17) + 0.1 * sin(a * 2.0 + s * 17.0 + uT * 0.3);
    float r = ${byPitch(RADIUS)} * body * (1.0 + fold + 0.24 * uSwell) + v.x * ${byPitch(MOVE)} * (0.25 + 0.75 * body);
    float turn = a + uT * ${f(TURN)} + s * 1.4;
    float x = (s - 0.5) * uW * ${byPitch(LENGTH)} * (1.0 + 0.04 * uSwell);
    float bend = 0.35 * sin(s * 4.2 + uT * 0.25) + v.y * ${f(SWAY)};
    return vec3(x, r * cos(turn) * 0.95 + bend, r * sin(turn));
  }
  // 空気の流れ。糸はこれに沿って伸びる
  vec3 stream(vec3 p) {
    vec3 a = sin(p.yzx * 0.9 + vec3(1.3, 4.1, 2.2) + uT * vec3(0.11, 0.09, 0.13));
    return a + 0.7 * sin(p.zxy * 2.1 + a * 1.4 + vec3(3.1, 0.4, 5.2) - uT * vec3(0.07, 0.12, 0.1));
  }
  // ほどけた粒: 体の表面のどこかから生えた糸に並ぶ。根もとは濃く、先ほどまばらに散る
  vec3 thread(vec4 sd) {
    float id = floor(sd.x * ${f(THREADS)});
    vec2 root = vec2(0.04 + 0.92 * hash(vec2(id, 1.7)), hash(vec2(id, 8.3)));
    vec3 q = surface(root);
    float len = ${f(THREAD_LEN)} * (0.25 + 0.75 * pow(hash(vec2(id, 4.9)), 2.0)) * (1.0 + 0.5 * uAway);
    float u = pow(sd.y, 0.85);
    vec3 out0 = normalize(vec3(q.x * 0.12, q.y, q.z) + 1e-4) + vec3(0.0, ${byPitch(LIFT_DUST)}, 0.0);
    for (int i = 0; i < 6; i++) q += normalize(out0 * (0.9 - 0.13 * float(i)) + stream(q)) * len * u / 6.0;
    vec3 fuzz = vec3(fract(sd.w * 91.7), fract(sd.w * 317.3), fract(sd.z * 173.9)) * 2.0 - 1.0;
    return q + fuzz * dot(fuzz, fuzz) * (0.07 + 0.2 * u * u + 0.3 * (1.0 - uGather) + 0.5 * step(0.8, fract(sd.w * 53.1)));
  }

  void main() {
    vec3 p = surface(aAt);
    // 面の向き(となりの点との差)から、布のような陰影をつける
    vec3 ds = surface(aAt + vec2(0.012, 0.0)) - p, da = surface(aAt + vec2(0.0, 0.016)) - p;
    vec3 n = normalize(cross(da, ds) + 1e-5);

    // 集まり: 粒ごとに順番があり、早い粒から体に吸い寄せられる
    float hold = uGather * (0.68 + 0.32 * uDense) * (1.0 - 0.4 * uRough);
    float on = smoothstep(aSeed.z * 0.85, aSeed.z * 0.85 + 0.3, hold);
    on *= step(0.07, fract(aSeed.w * 23.7)); // 体が濃くなっても、一部は糸のまま残る
    float loose = 1.0 - on;
    vec3 rnd = aSeed.xyz * 2.0 - 1.0;
    // ほんの少しだけ面から浮かせる(線のように細くなりすぎない)
    p += rnd * dot(rnd, rnd) * 0.035;
    if (loose > 0.002) p = mix(p, thread(aSeed), loose);
    // 鋭い声ほど、表面から塵がはじけ出る
    float cyc = fract(uT * (0.35 + 0.4 * aSeed.x) + aSeed.y);
    float spray = step(1.0 - 0.3 * uSharp, aSeed.w) * uSharp;
    p += (n + vec3(0.0, ${byPitch(LIFT_DUST)}, 0.0) * 0.6) * spray * cyc * 1.5;

    // ささやき: 帯ごとに一瞬だけ横へずれる
    float band = floor(p.y * 3.5), tick = floor(uT * 10.0);
    p.x += step(1.0 - 0.4 * uRough, hash(vec2(band, tick))) * uRough * (hash(vec2(band + 9.0, tick)) - 0.5) * 0.7;

    // 声のあと: 小さく、上へ、奥へ
    float tl = ${byPitch(TILT)} + 0.06 * sin(uT * 0.13);
    p.xy = mat2(cos(tl), sin(tl), -sin(tl), cos(tl)) * p.xy;
    p.xy *= (1.0 + p.z * 0.03) * (1.0 - 0.3 * uAway);
    p.y += ${byPitch(CENTER_Y)} + 0.6 * uAway;
    // 上の端の手前で、やわらかく止める
    float over = max(p.y - ${f(TOP - 1.6)}, 0.0);
    p.y = min(p.y, ${f(TOP - 1.6)}) + 1.6 * tanh(over / 1.6);

    // 明るさ: 光の向き + ふちの光。体が濃いほど、裏側の粒は隠れる
    float light = pow(clamp(dot(n, normalize(vec3(-0.35, 0.75, 0.55))) * 0.5 + 0.5, 0.0, 1.0), 2.4);
    float rim = pow(1.0 - abs(n.z), 3.0);
    float shade = 0.06 + 1.25 * light + 0.3 * rim;
    shade *= mix(1.0, smoothstep(-1.1, 0.35, p.z), 0.75 * uDense);
    float show = step(fract(aSeed.w * 7.3 + aSeed.z * 3.1), 0.34 + 0.66 * uDense); // 1 人のときは粒が少なく、霞のよう
    vLime = step(1.0 - ${f(LIME_SHARE)}, fract(aSeed.z * 53.0 + aSeed.x * 7.0)) * uTogether;
    vA = ${f(GAIN)} * uShow * show * mix(0.55 * (1.0 - 0.7 * aSeed.y), shade, on) * mix(1.5, 1.0, uDense) * (1.0 - spray * cyc) * (1.0 - 0.55 * uAway) * (0.5 + 0.5 * fract(aSeed.y * 19.0));
    vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.6)}, p.y); // 水面へ届く前に消える
    float size = uPx * mix(0.0095, 0.0135, fract(aSeed.x * 29.0)) * (1.0 + 0.05 * p.z); // どの粒もほぼ同じ細かさ
    gl_PointSize = max(1.0, size);
    vA *= min(1.0, size * size);
    vec4 mv = modelViewMatrix * vec4(p.xy, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const FRAG = /* glsl */ `
  varying float vA, vLime;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = vA * (1.0 - smoothstep(0.6, 1.0, d));
    gl_FragColor = vec4(mix(vec3(0.95), vec3(0.72, 1.5, 0.02), vLime) * a, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createVoiceBody({ worldW }) {
  const map = new Float32Array(MAP_S * MAP_A * 4);
  const mapTex = new THREE.DataTexture(map, MAP_S, MAP_A, THREE.RGBAFormat, THREE.FloatType);
  mapTex.needsUpdate = true;
  const uniforms = { uMap: { value: mapTex }, uW: { value: worldW }, uPx: { value: 200 } };
  for (const name of ['uT', 'uShow', 'uGather', 'uAway', 'uDense', 'uRough', 'uSharp', 'uSwell', 'uTogether', 'uPitch']) uniforms[name] = { value: 0 };

  const at = new Float32Array(COUNT * 2),
    seed = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    at[i * 2] = Math.random();
    at[i * 2 + 1] = Math.random();
    for (let j = 0; j < 4; j++) seed[i * 4 + j] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3)); // three.js が粒の数を知るため(位置はシェーダーで決まる)
  geo.setAttribute('aAt', new THREE.BufferAttribute(at, 2));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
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
  let warm = 3; // 開いた直後の数フレームだけ、見えない明るさで描いておく(最初の一声で、シェーダーの準備を待たせない)
  group.add(points);

  // ---------- 声 ----------
  const singers = new Map();
  function hueOf(sourceId, hue) {
    if (Number.isFinite(hue)) return hue;
    let h = 0;
    for (const ch of String(sourceId)) h = (h * 31 + ch.charCodeAt(0)) % 997;
    return h / 997;
  }
  let swell = 0,
    swellV = 0;
  // 声の高さを、見た目の 0..1 にする: 話し声の範囲を広げ、その人のいつもの高さからの変化を混ぜる
  function feel(raw, usual) {
    const abs = clamp01((raw - SPEECH[0]) / (SPEECH[1] - SPEECH[0])),
      own = clamp01(0.5 + (raw - usual) / (2 * OWN_RANGE));
    return clamp01(0.5 + (mix(abs, own, OWN) - 0.5) * 1.3);
  }
  function hear(sourceId, d) {
    let v = singers.get(sourceId);
    if (!v) {
      if (!(d.volume > 0)) return;
      const hue = hueOf(sourceId, d.hue);
      v = {
        around: Math.floor(hue * 5) - 2, // 波が体のまわりへ巻く向きと数(-2..2)。人によるちがい
        dir: Math.floor(hue * 10) % 2 ? 1 : -1, // 波が渡っていく向き
        level: 0,
        to: 0,
        quiet: 0,
        raw: d.pitch ?? 0.5, // 送られてきた高さ
        usual: d.pitch ?? 0.5, // その人のいつもの高さ
        pitch: feel(d.pitch ?? 0.5, d.pitch ?? 0.5), // 見た目に使う高さ(0 = 低い, 1 = 高い)
        clarity: d.clarity ?? 0.8,
        sharp: d.brightness ?? 0.4,
        phase: hue * 10,
        wave: new Float32Array(32),
        next: null,
      };
      singers.set(sourceId, v);
    }
    v.quiet = 0;
    const to = d.volume > 0 ? Math.min(1, Math.pow(d.volume, LIFT) * 1.1) : 0;
    if (to > 0 && v.to === 0 && v.level < 0.15) swellV += KICK / (1 + swell * 3 + singers.size * 0.4); // 話し始め: 体全体がひと息ふくらむ
    v.to = to;
    if (to > 0) v.next = { pitch: d.pitch ?? v.raw, clarity: d.clarity ?? v.clarity, sharp: d.brightness ?? v.sharp, wave: d.wave };
  }
  // 端末が抜けたら、急に消さずに静める
  function leave(sourceId) {
    const v = singers.get(sourceId);
    if (v) v.to = 0;
  }

  // 全員の声を、体の表面の地図へ足し合わせる。どの声も、地図の全体に波を作る
  function writeMap(total) {
    map.fill(0);
    const even = 1 / Math.pow(Math.max(1, total), 0.55); // 人が重なっても、足し算のまま激しくならないように均す
    for (const v of singers.values()) {
      if (v.level < 0.004) continue;
      const cyc = mix(CYCLES[0], CYCLES[1], v.pitch) * v.dir,
        slow = 1 - 0.75 * v.pitch, // 体ごとのうねりは、低い声ほど大きい
        k = v.level * even;
      for (let s = 0; s < MAP_S; s++) {
        const along = (s / (MAP_S - 1)) * cyc - v.phase;
        const sway = Math.sin(along * 0.6 * Math.PI * 2) * k * slow;
        for (let a = 0; a < MAP_A; a++) {
          const turn = along + (a / MAP_A) * v.around;
          const w = (turn - Math.floor(turn)) * 16, // 波形には 2 周期ぶん入っているので、半分で 1 周期
            i = w | 0,
            print = mix(v.wave[i], v.wave[(i + 1) % 16], w - i);
          const o = (a * MAP_S + s) * 4;
          map[o] += k * mix(Math.sin(turn * Math.PI * 2), print, PRINT);
          map[o + 1] += sway;
        }
      }
    }
    for (let o = 0; o < map.length; o += 4) {
      map[o] = Math.tanh(map[o]);
      map[o + 1] = Math.tanh(map[o + 1]);
    }
    mapTex.needsUpdate = true;
  }

  let show = 0,
    gather = 0,
    away = 0,
    dense = 0,
    rough = 0,
    sharp = 0,
    together = 0,
    pitch = 0.5;
  const ease = (k) => k * k * (3 - 2 * k);
  function update(dt, t, { pixelsPerUnit = 200 } = {}) {
    let total = 0,
      pitchSum = 0,
      speaking = 0,
      roughSum = 0,
      sharpSum = 0;
    for (const [id, v] of singers) {
      v.quiet += dt;
      if (v.quiet > STALE) v.to = 0;
      v.level += (v.to - v.level) * (1 - Math.exp(-dt * (v.to > v.level ? ATTACK : RELEASE)));
      const k = 1 - Math.exp(-dt * 9);
      if (v.next) {
        v.raw = v.next.pitch;
        v.usual += (v.raw - v.usual) * (1 - Math.exp(-dt / OWN_TIME));
        v.pitch += (feel(v.raw, v.usual) - v.pitch) * (1 - Math.exp(-dt / PITCH_IN));
        v.clarity += (v.next.clarity - v.clarity) * k;
        v.sharp += (v.next.sharp - v.sharp) * k;
        if (v.next.wave) for (let i = 0; i < 32; i++) v.wave[i] += (v.next.wave[i] - v.wave[i]) * k;
      }
      v.phase += dt * mix(FLOW[0], FLOW[1], v.pitch);
      if (v.to > 0) speaking++;
      total += v.level;
      pitchSum += v.level * v.pitch;
      roughSum += v.level * (1 - v.clarity);
      sharpSum += v.level * v.sharp;
      if (v.to === 0 && v.level < 0.003) singers.delete(id);
    }
    if (!speaking && show <= 0) {
      // 誰も話していなければ、何も描かない。次に話し始めたとき、また一から集まる
      group.visible = warm > 0; // 声があるまで、何も出さない
      if (warm > 0) warm--;
      show = gather = away = dense = rough = sharp = together = swell = swellV = 0;
      return;
    }
    if (show <= 0 && total > 0) pitch = pitchSum / total; // 最初の一声は、その高さの姿で現れる
    group.visible = true;
    if (speaking) {
      show = Math.min(1, show + dt / SHOW_IN);
      gather += (1 - gather) * (1 - Math.exp(-dt / GATHER_IN));
      away *= Math.exp(-dt / 0.1);
    } else {
      show = Math.max(0, show - dt / AWAY);
      gather *= Math.exp(-dt / GATHER_OUT);
      away += (1 - away) * (1 - Math.exp(-dt / (AWAY * 0.5)));
    }
    const follow = (now, to, tau) => now + (to - now) * (1 - Math.exp(-dt / tau));
    const crowd = 1 - Math.exp(-CROWD * total);
    dense = follow(dense, crowd, crowd > dense ? 0.12 : 2);
    if (total > 0.05) {
      pitch = follow(pitch, pitchSum / total, PITCH_IN); // 大勢のときは、みんなの平均
      rough = follow(rough, clamp01((roughSum / total - 0.15) * 1.3), 0.25);
      sharp = follow(sharp, clamp01((sharpSum / total) * 1.2), 0.25);
    }
    together = follow(together, speaking >= 2 ? 1 : 0, 0.6);
    // 話し始めのふくらみ: 行き過ぎずに戻る、やわらかいバネ
    swellV += (-60 * swell - 15 * swellV) * dt;
    swell = Math.min(1, swell + swellV * dt * 3);
    writeMap(total);
    uniforms.uT.value = t;
    uniforms.uPx.value = pixelsPerUnit;
    uniforms.uShow.value = ease(show);
    uniforms.uGather.value = gather;
    uniforms.uAway.value = ease(away);
    uniforms.uDense.value = dense;
    uniforms.uRough.value = rough;
    uniforms.uSharp.value = sharp;
    uniforms.uSwell.value = swell;
    uniforms.uTogether.value = together;
    uniforms.uPitch.value = pitch;
  }
  function resize(w) {
    uniforms.uW.value = w;
  }
  return { group, hear, leave, update, resize };
}
