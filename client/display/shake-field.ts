import * as THREE from 'three';
import type { Shake } from '../../shared/protocol.ts';
import { createSpray, makeJets, type Jet, type Run } from './shake-spray.ts';
import type { Quake, Sound } from './sound.ts';
import { toneColors, toneOf } from './tones.ts';
import { FLOOR_Y, clamp, clamp01, f, mix } from './world.ts';

// 振りの表現: 画面いっぱいに敷きつめた粒の大地。振ると、そこが一気に隆起して山になり、ひと振りごとに波が大地を走る。
// スマホの角度で、盛り上がる場所が動く(右へ傾ければ右、奥へ倒せば奥)。
// 山は手についていくが、一度出た波は、生まれた所を中心に広がるだけで、手にも山にもついていかない。波は勢いよく飛び出し、減速して、画面の端の外まで抜けていく。
// 先端からは粒が飛び散る(shake-spray.js)。ひと振りごとに、まだ見ていない新しい地形が盛り上がり、前の山はその場で沈む(形がぬるっと変わることはない)。
// hear(sourceId, { x, y, z, roll, pitch, twist }, 場所) に、手の速度(右・上・手前が +、いちばん強い振りの長さが 1)と、
// スマホの角度(-1〜1。roll: 右が下 = +, pitch: 奥へ倒す = +, twist: 右へひねる = +)を渡す。
// 回す速さ(rollSpeed, pitchSpeed, twistSpeed。-1〜1)は、鋭い波頭になる: 右へ素早く返せば右へ、奥へなら奥へ飛んでいき、
// ひねれば、腕が渦を巻いて広がる。速いほど、高く、遠くまで。ゆっくり傾けるだけなら、波頭は出ない(山が動くだけ)。
// 全員ぶんの盛り上がりと波を、粗い地図(MAP)にまとめてから、粒がそれを読む。人数が増えても、粒の数は変わらない。

// ---------- 調整 ----------
const PEOPLE = 64; // 同時に出せる人数
const COLS = 900,
  ROWS = 600; // 粒の数(横 × 奥行き)
const START = 0.06; // この強さから隆起する(手のぶれでは動かさない)
const GROW = 0.045; // 盛り上がる速さ(秒)
const CALM = 0.2; // 弱まったとき、低くなる速さ(秒)
const HOLD = 2.5; // 手を止めてから、山が残る秒数(この間も、傾きで動かせる)。input.js / motion.js の GLOW と合わせる
const FADE = 0.4; // そのあと沈んでいく速さ(秒)
const REMAIN = 0.28; // 手を止めているときの、山の高さの割合
const STALE = 0.2; // これだけ知らせが来なければ、手が止まったとみなす
const PUNCH = 1.5; // 振りの強さの効き方(大きいほど、弱い振りと強い振りの差が開く)
const RENEW = 0.45; // 新しい山に替わる間隔の下限(秒)。短いほど次々に替わる。短すぎるとちらつく
const SINK = 0.11; // 前の山が沈む速さ(秒)
const SCATTER = [0.5, 0] as const; // 新しい山が、手の場所からずれる幅(山の半径に対する割合)[振った向き, でたらめ]。でたらめは 0: 場所は、振った人の手だけが決める
const HEIGHT = 4.6; // 山の高さ(画面の高さが 10)
const SIZE = [1.7, 3.5] as const; // 山の広がり(半径)[弱い, 強い]
const STRETCH = 0.6; // 振った向きへ、山が長くなる割合
const MOVE = [0.31, 2.7] as const; // 傾けたとき、山が動く幅 [横: 画面の幅に対する割合, 縦]
const FOLLOW = 0.07; // 傾きについていく速さ(秒)。動くのは、いま振っている山だけ
const SPIRAL = 1; // ひねったとき、尾根が渦を巻く強さ
const WAVE = 0.95; // 大地を走る波の高さ
// スマホの面が、そのまま大地の面になる(手元の輪と同じ)。手首を返すと、粒の大地が 3D で回る。中心は、いまの手首の向き。
// 外側ほど、少し前の向きになるので、返している間は、大地が中心から外へねじれていく。山も一緒に傾く
const TURN_WIDE = [7.8, 2.1] as const; // 回る範囲の半径 [1 人, 大勢]
const TURN_CORE = 0.35; // そのうち、手首の向きそのままに回る所の割合。外は、だんだん平らな大地へつながる
const TURN_LATE = 2; // 外側の遅れ(走る波が届く時間の何倍か)。大きいほど、よくねじれる
const TURN_FULL = 1.15; // いちばん大きい角度(ラジアン)。これより立てると、板が真横から見えて、粒が消える
const TURN_AWAY = 0.5; // 奥へ倒すときは、角度をこの割合まで抑える(斜め上から見ているので、すぐ真横になってしまう)
const TURN_LIGHT = 1.0; // 回っている大地の明るさ
const TURN_W = 96, TURN_H = 48;
// 走る波にも、傾きが残る。右へ傾けると、右側が沈み、左側が持ち上がる
const LEAN = 1.6; // 走る波の、持ち上がる側の高さ。波は、生まれた瞬間の傾きのまま走るので、手首を返しながら振ると、波がねじれる
const LEAN_FAR = 0.25; // 遠くまで走る間の、傾きの減り方(0 = 減らない)
const HILL_LEAN = 0.5; // 山が、いまの傾きにつれて片側へ高くなる割合
const ECHO = 0.45; // 波のうしろに続く、手の動きの跡(手元の輪の列)の高さ。0 = なし
const ECHO_EVERY = 0.07; // その間隔(秒)
const ECHO_LAST = 0.32; // 続く長さ(秒)。長いと、波が重なってごちゃつく
const LAND = 0.4; // 山の形のうち、地形(でたらめ)が決める割合。残りは、手の動きが決める
const TURN_RISE = 0.7; // 振らずに、素早く回した・ひねったときの、山の高さ(振ったときに対する割合)
const LAND_FINE = 0.62; // 山に使う地形の細かさ(いつもの平らな大地は 0.34)。細かいので、山の形ではなく、岩肌に見える
const RUN: Run = [5, 0.28, 7]; // 波の走り方 [弾けて飛び出す長さ, その減速の速さ(秒), 減速したあと、画面の端の外まで抜けていく速さ]。はじめは 長さ ÷ 秒 の速さ。秒が小さいほど、弾ける
const CREST_RUN: Run = [6.5, 0.3, 8]; // 波頭の走り方(同じ)
const SNAP = [0.055, 0.035] as const; // 先端が通ったあと [高いままの秒数, 引いていく速さ(秒)]。小さいほど、細く鋭い。大きいと、こぶがぬるっと滑って見える
const WIDEN = 0.4; // 広がるにつれて、波の幅が太くなる割合(1 秒あたり)
const START_R = 2.4; // 波が走り出す所(中心からの距離)。山のふもとなので、山が盛り上がるのと同時に、もう外へ走っている。0 = 山の中心から
const GAP = 0.65; // 振り続けている間、大きな波を出す間隔(秒)。短いほど、波が重なってごちゃつく
const BETWEEN = 0.2; // その間の振りの波の高さ(大きな波に対する割合)。3 人以上のときは出さない
const REACH = 4.5; // 波が低くなっていく長さ(大きいほど、端まで高いまま)
const CROWD_FAR = [0.5, 3.5] as const; // 大勢のとき、波を画面の端まで出さない [この混みぐあいから短くする(0.5 = 5 人くらい), いちばん混んだときの長さ]
const CREST = 3.4; // 素早く回したとき、飛んでいく波頭の高さ
const CREST_REACH = [2.5, 6] as const; // 波頭が低くなっていく長さ[ゆっくり, 速い]
const CREST_PUNCH = 1.3; // 回す速さの効き方(大きいほど、ゆっくりと速いの差が開く)
const ARM_TURN = 13; // いちばん速くひねったとき、2 本の渦の腕が回る速さ(ラジアン/秒)
const ROUGH = 0.18; // 波と波頭の先端の乱れ。先に走る所と遅れる所の差(進んだ距離に対する割合)。0 = きれいな円
const TONGUE = 0.65; // 先端の高低差。大きいほど、舌のようにちぎれる(0 = どこも同じ高さ)
const VARY = 0.45; // 乱れの強さと細かさが、波ごとに違う幅
const TONGUES = 1.8; // 舌の細かさ(大きいほど、細かく分かれる)
const RAGGED = 0.3; // 先端の細かいギザギザ(地面の起伏に引っかかる幅)
const RIDGE_LIGHT = 2.6; // 山の尾根の光。描いた線や声の縁と並んでも、負けないように
const WAVE_LIGHT = 1.5; // 走る波の、先端の光
const CREST_LIGHT = 1.1; // 波頭そのものの明るさ(影の側へ飛んでも見えるように)
const REST = 0.12; // 誰も振っていないときの、粒の明るさ
const GAIN = 3.8; // 隆起した所の明るさ
const GLOW_MAX = 1.15; // 1 粒の明るさの上限。1 を超えた分だけ、にじんで光る。大きいと、振りの光だけが目立ちすぎる
const HUSH = 1.5; // 描いている先端のまわりで、大地が沈む半径(描いた粒に場所をゆずる)
const HUSH_DARK = 0.45; // そのとき暗くなる割合。大きいと、暗い円が追いかけてくるように見える
const HUSH_ROUGH = 0.6; // その縁の乱れ(0 = きれいな円)
// 音(どんっ)を鳴らす瞬間: 強いと分かったらすぐ。弱い振りは、頂点を越えたとき
const SURE = 0.4; // この速さを超えたら、すぐ鳴らす
const STRUCK = 0.94; // いちばん強いときの、この割合まで落ちたら、頂点を越えたとみなす
const HEARD = 0.22; // この強さより弱い振りは、鳴らさない
const RECOIL = 0.25; // 大きな一撃のあと、この秒数は次を鳴らさない(手の反動で「どんっ、どん」と 2 回に聞こえないように)
// 地響き: 山が動く速さ(1 秒あたり)[この速さから鳴る, いちばん大きく鳴る]。画面の高さが 10
const QUAKE = [0.9, 15] as const;
const GENTLE = [0.2, 0.6] as const; // 波が出始める振りの強さと、いつもの高さになる強さ。弱い振りでは、山だけが動く(低い波は、暗い輪に見えるだけなので出さない)
const HUSH_BACK = 0.8; // 元に戻る速さ(秒)
const TONE_MIX = 0.75; // 盛り上がった所の、色の濃さ(0 = 白)。どの粒も同じだけ染める。一部の粒だけを濃く染めると、斑点に見えてしまう
const GRAIN_SIZE = 0.0172; // 大地の粒の大きさ
const POUR = 2.2; // 振っている間、山のふもとから出続ける粒の多さ(1 = 1 秒に、山が 1 回盛り上がる分)
const TONE_GAIN = 1.5; // その人の色の粒の明るさ(白い粒と、同じ強さに見えるように)
const SMALL = 0.34; // 大勢のとき、山の広がりが何倍まで小さくなるか(全員同じ)
const CROWD = 6; // 何人くらいから小さくなるか(大きいほどゆっくり)

const TOP = 5.7; // 大地の奥の端(画面の上の端は 5)
const SPAN = TOP - FLOOR_Y;
const FAR = 0.5; // 奥の端が、手前の何倍の大きさに見えるか
const DEEP = 24; // 大地の奥行き(模様の細かさに使う)
const SQUASH = 0.72; // 斜めから見ているので、丸い山は縦につぶれる
const MAP_W = 192,
  MAP_H = 96;
const LAND_W = 1360,
  LAND_H = 920; // 地形を描いておく絵の細かさ
const LAND_SPAN = 2.2; // 絵が覆う横幅(画面の幅に対する割合。奥の端まで入る)
const LANDS = 3; // 山に使う地形の数
const STEP = 0.016; // 手の動きの記録の間隔(秒)
const STEPS = 160; // 約 2.6 秒。いちばん遅い波が、端に届くまでより長く

const ease = (dt: number, secs: number) => 1 - Math.exp(-dt / secs);

// 地形を 4 枚、あらかじめ絵に描いておく(R, G, B = 山に使う地形, A = いつもの平らな大地)。種を替えると、別の地形になる
const LAND_VERT = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const LAND_FRAG = /* glsl */ `
  varying vec2 vAt;
  uniform float uW;
  uniform vec2 uSeeds[4];
  float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float noise(vec2 p) {
    vec2 i = floor(p), q = p - i, w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), w.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), w.x), w.y);
  }
  // 動かない地形: とがった尾根が、大きいものから小さいものへ重なる
  float land(vec2 g, vec2 seed, float fine) {
    vec2 p = vec2(g.x, g.y * ${f(DEEP)}) * fine + 40.0 + seed;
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
  void main() {
    vec2 g = vec2((vAt.x - 0.5) * uW * ${f(LAND_SPAN)}, vAt.y);
    gl_FragColor = vec4(land(g, uSeeds[0], ${f(LAND_FINE)}), land(g, uSeeds[1], ${f(LAND_FINE)}), land(g, uSeeds[2], ${f(LAND_FINE)}), land(g, uSeeds[3], 0.34));
  }
`;

// 大地の場所 g = (横, 奥行き 0〜1) → 画面の場所と高さ。粒と、奥を隠す面の両方で使う
const GROUND = /* glsl */ `
  uniform sampler2D uMap, uPeaks, uLand, uTint; // uPeaks = どの地形が、どれだけ盛り上がっているか
  uniform sampler2D uTurn, uUpright; // 大地が 3D で回った分 [右へ, 奥へ, 上へ, 明るさ] / 上だった向きが、どれだけ動いたか
  uniform float uW, uPx;
  float persp(float v) { return 1.0 / (1.0 + v * ${f(1 / FAR - 1)}); }
  vec2 flatAt(vec2 g) { float c = persp(g.y); return vec2(g.x * c, ${f(FLOOR_Y)} + ${f(SPAN / (1 - FAR))} * (1.0 - c)); }
  vec2 cell(vec2 at) { return vec2(at.x / (uW * 1.1) + 0.5, (at.y - ${f(FLOOR_Y)}) / ${f(SPAN)}); }
  vec4 mapAt(vec2 at) { return texture2D(uMap, cell(at)); }
  // 波と波頭は、地面の起伏に引っかかって、細かくギザギザになる。山は、正確な場所を読む
  vec4 feel(vec2 g, float l) {
    vec2 at = flatAt(g);
    vec4 m = mapAt(at), w = mapAt(at + vec2(1.0, -0.6) * (l - 0.35) * ${f(RAGGED)} * persp(g.y));
    return vec4(m.x, w.y, m.z, w.w);
  }
  float crestOf(vec4 m) { return 2.6 * (1.0 - exp(-m.w / 2.6)) * (1.0 - 0.75 * m.z); } // 描いている所では、低くする
  float ridge; // いま調べた所が、尾根にどれだけ近いか
  float heightAt(vec2 g) {
    vec4 lands = texture2D(uLand, vec2(g.x / (uW * ${f(LAND_SPAN)}) + 0.5, g.y));
    vec3 k = texture2D(uPeaks, cell(flatAt(g))).rgb, q = lands.rgb;
    k /= max(0.0001, k.x + k.y + k.z);
    float l = lands.a;
    vec4 m = feel(g, l);
    float up = 1.9 * (1.0 - exp(-m.x / 1.9)); // 人の山が重なっても、高くなりすぎない
    ridge = smoothstep(0.5, 0.95, dot(k, q));
    q = mix(vec3(0.45), q, ${f(LAND)});
    float foot = smoothstep(0.0, 0.09, g.y); // 手前の端は持ち上げない(足元に穴をあけない)
    return foot * (${f(HEIGHT)} * up * dot(k, 0.16 + q * sqrt(q) + 0.5 * up * up * (0.35 + q)) + m.y * (0.55 + 0.6 * l) + crestOf(m) * (0.7 + 0.8 * l) - 0.12 * m.z) + 0.1 * l;
  }
  vec3 upright = vec3(0.0, 0.0, 1.0); // いま調べた所の、大地の上の向き(右, 奥, 上)
  float turnLit = 0.0, deeper = 0.0; // 明るさ / 回って、奥へ動いた分
  vec2 raise(vec2 g, float h) {
    float c = persp(g.y);
    vec2 at = flatAt(g);
    vec4 t = texture2D(uTurn, cell(at));
    upright = normalize(vec3(0.0, 0.0, 1.0) + texture2D(uUpright, cell(at)).xyz);
    turnLit = t.w;
    vec3 to = t.xyz * smoothstep(0.0, 0.16, g.y) + upright * h * c;
    at.x = at.x * (1.0 + 0.035 * h) + to.x; // 手前へ迫ってくる
    float far = at.y + to.y * ${f(SQUASH)}, near = clamp(1.0 - (far - ${f(FLOOR_Y)}) * ${f((1 - FAR) / SPAN)}, 0.45, 1.05);
    deeper = (1.0 / near - 1.0) / ${f(1 / FAR - 1)} - g.y;
    at.y = far + to.z;
    return at;
  }
  // 重なりの前後は、ほかの表現より奥の、ごく薄い範囲だけを使う(線や声を隠さない)
  vec4 place(vec2 at, float v, float back) {
    vec4 p = projectionMatrix * modelViewMatrix * vec4(at, 0.0, 1.0);
    p.z = 0.985 + 0.014 * clamp(v + deeper, -0.03, 1.05) + back;
    return p;
  }
`;
const VERT = /* glsl */ `
  ${GROUND}
  attribute vec4 aSeed;
  varying float vA;
  varying vec3 vTone;
  void main() {
    vA = 0.0; vTone = vec3(0.95);
    gl_PointSize = 1.0;
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vec2 g = vec2(position.x * uW * ${f(0.54 / FAR)}, position.y);
    float c = persp(g.y);
    if (abs(g.x * c) > uW * 0.56) return; // 画面の外の粒は、計算しない
    float h = heightAt(g), top = ridge;
    vec2 e = vec2(0.09, ${f(0.09 / DEEP)});
    vec2 slope = vec2(heightAt(g + vec2(e.x, 0.0)) - h, heightAt(g + vec2(0.0, e.y)) - h) / 0.09;
    vec3 n = normalize(vec3(-slope, 1.0));
    vec4 m = feel(g, texture2D(uLand, vec2(g.x / (uW * ${f(LAND_SPAN)}) + 0.5, g.y)).a);
    float crest = crestOf(m);
    vec2 at = raise(g, h);
    vec3 half_ = vec3(0.0, 0.0, 1.0) + upright; // 斜面の向きも、大地と一緒に傾ける
    n = n - half_ * dot(half_, n) / (1.0 + upright.z) + 2.0 * n.z * upright;
    float up = smoothstep(0.02, 0.5, m.x), run = min(1.0, max(m.y, -0.4 * m.y) * 1.8); // 沈んだ側は、暗く
    // 左上からの光。山の片側が光り、反対側は影になる
    float light = pow(max(0.0, dot(n, normalize(vec3(-0.62, 0.35, 0.62)))), 2.2);
    float still = mix(light, max(light, 0.4), smoothstep(0.0, 0.06, m.x + abs(m.y) + crest + m.z + turnLit)); // 動いている所のまわりに、暗い輪を作らない
    vA = ${f(REST)} * (0.45 + 1.1 * still) * (1.0 - ${f(HUSH_DARK)} * m.z) + (${f(GAIN)} * up * (0.03 + 0.72 * light + 0.3 * smoothstep(1.5, 4.5, h)) + ${f(RIDGE_LIGHT)} * up * top * smoothstep(0.5, 2.6, h) * (0.35 + 0.65 * light) + ${f(WAVE_LIGHT)} * run * (0.25 + 0.75 * light) + ${f(TURN_LIGHT)} * turnLit * (0.13 + light) + min(1.0, crest * crest * 1.5) * (${f(CREST_LIGHT)} + 1.1 * light)) * (1.0 - 0.5 * m.z);
    vA *= (0.55 + 0.9 * aSeed.x) * mix(1.0, 0.62, g.y);
    vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.25)}, at.y);
    vec4 tint = texture2D(uTint, cell(flatAt(g))); // 盛り上げた人の色 × 高さ
    vTone = mix(vTone, tint.rgb / max(tint.a, 0.001) * ${f(TONE_GAIN)}, min(1.0, ${f(TONE_MIX)} + 0.2 * top * up) * smoothstep(0.02, 0.5, tint.a));
    float size = uPx * ${f(GRAIN_SIZE)} * c * (0.9 + 0.2 * aSeed.z + 0.04 * h + 0.3 * up);
    gl_PointSize = max(1.0, size);
    vA *= min(1.0, size * size);
    gl_Position = place(at, g.y, 0.0);
  }
`;
const FRAG = /* glsl */ `
  varying float vA;
  varying vec3 vTone;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = vA * (1.0 - smoothstep(0.6, 1.0, d));
    if (a < 0.003) discard;
    vec3 lit = min(vTone * a, ${f(GLOW_MAX)}); // 1 を超えた所は、にじんで光る
    gl_FragColor = vec4(lit, min(1.0, max(lit.r, max(lit.g, lit.b)))); // 粒が重なっても、1 粒の明るさより上へは行かない(白くつぶれない)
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

type Triple = [number, number, number];
interface Spot {
  x: number;
  y: number;
}

// 山
interface Mound {
  land: number; // どの地形か
  rise: number;
  dx: number;
  dy: number;
  tall: number;
  was: number; // 前のコマの高さ
  R: number;
  x: number;
  y: number;
  long: number;
  axis: number;
  twist: number;
  lean: Spot; // 傾き(右へ・奥へ、どれだけ持ち上がるか)
}

// ひと振りごとの波。時刻は STEP を 1 とする
interface Wave {
  gain: number;
  at: number; // 生まれた時刻
  end: number;
  cx: number; // 場所は、生まれたときのまま動かない
  cy: number;
  rough: number;
  tongue: number;
  fine: number;
  jets: Jet[] | null;
  struck: boolean; // 一撃の音を鳴らしたか
  dir: number;
  peak: number;
  strong: number;
  twist: number;
  x: number; // 乱れの模様の、どこを使うか
  y: number;
}

interface Trail {
  dir: Triple | null;
  along: number;
  peak: number;
  rested: number;
  big: number; // 最後に大きな波が生まれた時刻
  list: Wave[]; // 新しい順
}
const newTrail = (): Trail => ({ dir: null, along: 0, peak: 0, rested: 0, big: -Infinity, list: [] });

const ANGLES = ['roll', 'pitch', 'twist'] as const;
type Angles = Record<(typeof ANGLES)[number], number>;
// 向きが届かないとき(マウスで試すとき)は、角度から作る
function facingFrom({ roll, pitch, twist }: Angles) {
  const v = [-0.7 * pitch, 0.75 * roll, -1.1 * twist], a = Math.hypot(...v);
  return a < 1e-4 ? [0, 0, 0, 1] : [...v.map((n) => (n / a) * Math.sin(a / 2)), Math.cos(a / 2)];
}

interface Person {
  home: Spot;
  at: Spot; // いまの中心
  mounds: Mound[]; // 最後のものが、いま振っている山。ほかは、沈んでいく前の山
  waves: Trail; // 広がっている途中の波。ひと振りごとに、先端の乱れ方が違う
  crests: Trail; // 波頭も同じ
  stroke: { x: number; y: number; z: number; turning: boolean } | null; // いまのひと振りの向き
  renewed: number; // 山が替わってからの秒数
  rested: number; // 手が止まっていた秒数
  want: Triple;
  v: Triple;
  past: Float32Array; // 手の速度の記録
  lean: Spot; // いまの傾き。右へ・奥へ 1 進むと、どれだけ持ち上がるか(-1〜1)
  leans: Float32Array; // その記録
  facing: number[]; // スマホの向き(四元数)
  wantFacing: number[];
  facings: Float32Array; // その記録
  spin: Triple; // 回す速さ(右へ・奥へ・ひねり)
  wantSpin: Triple;
  turns: Float32Array; // 回す速さと、渦の腕の角度の記録
  arm: number;
  spun: number; // 最後に素早く回してからの秒数
  struck: number; // 最後の大きな一撃の時刻
  slide: number; // 山が動く速さ
  quake: Quake; // 音に伝えること
  clock: number;
  step: number;
  along: [number, number]; // 最近の振りの向き(行きと帰りは、同じ向きとして数える)
  tilt: Angles;
  angle: Angles;
  tone: number; // その人の色の番号(tones.ts)
  power: number;
  glow: number;
  still: number;
  quiet: number;
  crowd: number;
  fresh: boolean; // まだ一度も動かしていない
  gone: boolean;
}

export function createShakeField({ worldW, renderer, sound }: { worldW: number; renderer: THREE.WebGLRenderer; sound: Pick<Sound, 'impact' | 'sparks'> }) {
  const map = new Float32Array(MAP_W * MAP_H * 4), // R = 盛り上がり, G = 波, B = 描いた粒にゆずる所, A = 素早く回したときの波頭
    half = new Uint16Array(map.length),
    mapTex = new THREE.DataTexture(half, MAP_W, MAP_H, THREE.RGBAFormat, THREE.HalfFloatType);
  mapTex.minFilter = mapTex.magFilter = THREE.LinearFilter;
  mapTex.needsUpdate = true;
  const peaks = new Float32Array(MAP_W * MAP_H * 4), // 地形ごとの盛り上がり
    peaksHalf = new Uint16Array(peaks.length),
    peaksTex = new THREE.DataTexture(peaksHalf, MAP_W, MAP_H, THREE.RGBAFormat, THREE.HalfFloatType);
  peaksTex.minFilter = peaksTex.magFilter = THREE.LinearFilter;
  peaksTex.needsUpdate = true;
  const tint = new Float32Array(MAP_W * MAP_H * 4), // 盛り上げた人の色 × 高さ, A = 高さの合計
    tintHalf = new Uint16Array(tint.length),
    tintTex = new THREE.DataTexture(tintHalf, MAP_W, MAP_H, THREE.RGBAFormat, THREE.HalfFloatType);
  tintTex.minFilter = tintTex.magFilter = THREE.LinearFilter;
  tintTex.needsUpdate = true;
  const dataMap = () => {
    const now = new Float32Array(TURN_W * TURN_H * 4), half = new Uint16Array(now.length), tex = new THREE.DataTexture(half, TURN_W, TURN_H, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return { now, half, tex };
  };
  const turnMap = dataMap(), uprightMap = dataMap();
  const landRT = new THREE.WebGLRenderTarget(LAND_W, LAND_H, { type: THREE.HalfFloatType, depthBuffer: false });
  const newSeed = () => new THREE.Vector2(Math.random() * 160, Math.random() * 160);
  const seeds = [newSeed(), newSeed(), newSeed(), new THREE.Vector2()];
  const uniforms = { uPeaks: { value: peaksTex }, uLand: { value: landRT.texture }, uSeeds: { value: seeds }, uMap: { value: mapTex }, uW: { value: worldW }, uPx: { value: 200 }, uTint: { value: tintTex }, uTurn: { value: turnMap.tex }, uUpright: { value: uprightMap.tex } };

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
    new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor })
  );
  points.renderOrder = -1; // いちばん奥

  const nx = 260,
    ny = 200,
    grid = new Float32Array((nx + 1) * (ny + 1) * 3),
    index: number[] = [];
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
  const spray = createSpray({ uniforms, ground: GROUND, deep: DEEP, runs: [RUN, CREST_RUN] });
  group.add(hide, points, spray.points);

  // 地形を絵に描く。種が替わったときと、画面の幅が変わったときだけ
  const landScene = new THREE.Scene(),
    landCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    landQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { uW: uniforms.uW, uSeeds: uniforms.uSeeds }, vertexShader: LAND_VERT, fragmentShader: LAND_FRAG, depthTest: false, depthWrite: false }));
  landQuad.frustumCulled = false;
  landScene.add(landQuad);
  let stale = true;
  function drawLand() {
    if (!stale) return;
    stale = false;
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(landRT);
    renderer.render(landScene, landCamera);
    renderer.setRenderTarget(before);
  }

  // どの地形で盛り上げるか。使い終わって平らになった地形は、すぐ新しい地形に替える。
  // 大勢で、どれも使われ続けているときは、1 枚ずつ休ませて、空いたら替える
  const spent = new Array(LANDS).fill(false);
  let resting = -1;
  function renewLands() {
    const used = new Array(LANDS).fill(0);
    for (const P of people.values()) for (const M of P.mounds) used[M.land]++;
    for (let i = 0; i < LANDS; i++)
      if (spent[i] && !used[i]) {
        seeds[i].copy(newSeed());
        spent[i] = false;
        stale = true;
        if (resting === i) resting = -1;
      }
    if (resting < 0 && spent.every(Boolean)) resting = used.indexOf(Math.min(...used));
  }
  function pickLand(P: Person) {
    const own = P.mounds.at(-1)?.land,
      open = [...spent.keys()].filter((i) => i !== resting && i !== own),
      fresh = open.filter((i) => !spent[i]),
      from = fresh.length ? fresh : open;
    const land = from[Math.floor(Math.random() * from.length)];
    spent[land] = true;
    return land;
  }

  const people = new Map<string, Person>();
  const hush = new Float32Array(MAP_W * MAP_H);
  let hushed = 0, // ゆずっている所が残っている時間
    dirty = false;

  // 山の中心。1 人なら画面の真ん中、増えたら、ほかの人から遠い所を選ぶ
  function freeSpot(taken: Spot[]): Spot {
    if (!taken.length) return { x: 0, y: -0.5 };
    const many = clamp01(taken.length / 12);
    let best = { x: 0, y: 0, near: -1 };
    for (let i = 0; i < 40; i++) {
      const x = (Math.random() - 0.5) * worldW * mix(0.6, 0.94, many),
        y = mix(mix(-1.4, -2.9, many), mix(1.4, 3.4, many), Math.random());
      let near = 8;
      for (const p of taken) near = Math.min(near, Math.hypot(p.x - x, (p.y - y) * 1.4));
      if (near > best.near) best = { x, y, near };
    }
    return best;
  }

  // at = 描いている人の玉の場所。なければ、空いている所を選ぶ。taken = ほかの人がいる所
  function hear(sourceId: string, d: Partial<Shake> & { hue?: number }, at: Spot | null = null, taken: Spot[] = []) {
    const { x, y, z = 0, rollSpeed = 0, pitchSpeed = 0, twistSpeed = 0 } = d;
    if (x === undefined || y === undefined) return; // 向きの分からない振りは、形にできない
    const size = Math.hypot(x, y, z),
      spin = [rollSpeed, pitchSpeed, twistSpeed],
      pace = Math.hypot(...spin);
    let P = people.get(sourceId);
    if (!P) {
      if (size < START && pace < START) return; // ゆっくり傾けただけでは、隆起しない
      if (people.size >= PEOPLE) people.delete([...people].reduce((a, b) => (b[1].still > a[1].still ? b : a))[0]); // いちばん長く止まっている人の場所を譲ってもらう
      const spot = at ?? freeSpot([...taken, ...[...people.values()].map((o) => o.home)]);
      P = {
        home: { x: spot.x, y: spot.y },
        at: { x: spot.x, y: spot.y },
        mounds: [],
        waves: newTrail(),
        crests: newTrail(),
        stroke: null,
        renewed: Infinity,
        rested: Infinity,
        want: [0, 0, 0],
        v: [0, 0, 0],
        past: new Float32Array(STEPS * 2),
        lean: { x: 0, y: 0 },
        leans: new Float32Array(STEPS * 2),
        facing: [0, 0, 0, 1],
        wantFacing: [0, 0, 0, 1],
        facings: Float32Array.from({ length: STEPS * 4 }, (_, i) => (i % 4 === 3 ? 1 : 0)),
        spin: [0, 0, 0],
        wantSpin: [0, 0, 0],
        turns: new Float32Array(STEPS * 4),
        arm: 0,
        spun: Infinity,
        clock: 0,
        struck: -Infinity,
        slide: 0,
        quake: { fast: 0, x: 0 },
        step: -1,
        along: [0, 0],
        tilt: { roll: 0, pitch: 0, twist: 0 },
        angle: { roll: 0, pitch: 0, twist: 0 },
        tone: 0,
        power: 0,
        glow: 0,
        still: 0,
        quiet: 0,
        crowd: 0,
        fresh: true,
        gone: false,
      };
      people.set(sourceId, P);
    }
    const cap = 1 / Math.max(1, size); // どれだけ強く振っても、上限は全員同じ
    P.want = [x * cap, y * cap, z * cap];
    P.wantSpin = spin.map((n) => n / Math.max(1, pace)) as Triple;
    for (const key of ANGLES) P.tilt[key] = d[key] ?? P.tilt[key];
    P.wantFacing = d.facing ?? facingFrom(P.tilt);
    if (P.fresh) P.angle = { ...P.tilt };
    if (at) P.home = { x: at.x, y: at.y };
    if (size >= START || pace >= START) {
      P.still = 0;
      P.gone = false;
    }
    P.quiet = 0;
    if (d.hue !== undefined) P.tone = toneOf(d.hue);
  }
  function leave(sourceId: string) {
    const P = people.get(sourceId);
    if (!P) return;
    P.want = [0, 0, 0];
    P.wantSpin = [0, 0, 0];
    P.gone = true;
  }

  // 先端の乱れの模様(くり返せる)。[進みの速い遅い, 高さ] を -1〜1 で
  const GRAIN = 256,
    GRAIN_PER = GRAIN / 16; // 長さ 16 でひと回り
  const grain = (() => {
    const octave = (n: number) => {
      const v = Float32Array.from({ length: n * n }, () => Math.random() * 2 - 1),
        s = (k: number) => k * k * (3 - 2 * k);
      return (x: number, y: number) => {
        const i = Math.floor(x * n),
          j = Math.floor(y * n),
          a = s(x * n - i),
          at = (p: number, q: number) => v[(q % n) * n + (p % n)];
        return mix(mix(at(i, j), at(i + 1, j), a), mix(at(i, j + 1), at(i + 1, j + 1), a), s(y * n - j));
      };
    };
    const out = new Float32Array(GRAIN * GRAIN * 2),
      warpX = octave(5),
      warpY = octave(5),
      wild = octave(6); // 荒れる所と、なめらかに続く所の分かれ方
    for (let c = 0; c < 2; c++) {
      const wide = octave(4),
        mid = octave(11),
        small = octave(27),
        fine = octave(61);
      for (let i = 0; i < GRAIN * GRAIN; i++) {
        const u = (i % GRAIN) / GRAIN,
          v = Math.floor(i / GRAIN) / GRAIN,
          x = (u + 0.07 * warpX(u, v) + 1) % 1, // ゆがめて、こぶが等間隔に並ばないようにする
          y = (v + 0.07 * warpY(u, v) + 1) % 1,
          k = clamp01(0.5 + 1.5 * wild(x, y)),
          rough = k * k * (3 - 2 * k);
        out[i * 2 + c] = clamp((c ? 0.45 : 1.1) * wide(x, y) + rough * (1.15 * mid(x, y) + 0.6 * small(x, y) + 0.3 * fine(x, y)) - (c ? 0.25 * rough : 0), -1, 1);
      }
    }
    return out;
  })();
  // 手が折り返すたびに、次の波の乱れ方を決める。走っている途中の波は、生まれたときの乱れ方のまま
  const vary = () => 1 + (Math.random() * 2 - 1) * VARY;
  function mark(P: Person, trail: Trail, v: Triple, dt: number, run: Run) {
    const size = Math.hypot(...v),
      d = trail.dir,
      along = d ? v[0] * d[0] + v[1] * d[1] + v[2] * d[2] : 0,
      back = !!d && trail.peak > 0.12 && along < 0; // はっきり振ったあと、逆へ動き始めた
    if (back || (size > 0.1 && (!d || trail.rested > 0.12))) {
      // 折り返した瞬間(前のコマとの間で、ちょうど 0 になった時刻)から、次の波とする
      const turned = back ? P.clock + (dt * trail.along) / Math.max(1e-6, trail.along - along) : P.clock;
      // 振り続けている間は、大きな波を間引く(毎回出すと、画面が波で埋まる)。強さは生まれたときに決めて、途中では変えない
      const big = trail.rested > 0.12 || !trail.list.length || turned - trail.big > GAP;
      if (big) trail.big = turned;
      if (trail.list.length) trail.list[0].end = turned / STEP; // 前の波は、ここまで
      trail.list.unshift({ gain: big ? 1 : BETWEEN * Math.max(0, 1 - 3 * P.crowd), end: Infinity, at: turned / STEP - (trail.list.length ? 0 : JOIN), cx: P.at.x, cy: P.at.y, rough: ROUGH * vary(), tongue: TONGUE * vary(), fine: vary(), jets: big ? makeJets() : null, struck: false, dir: 0, peak: 0, strong: 0, twist: 0, x: Math.random() * GRAIN, y: Math.random() * GRAIN }); // 新しい順。場所(cx, cy)は、生まれたときのまま動かない
      const old = P.clock / STEP - STEPS,
        end = trail.list.findIndex((w) => w.at < old);
      if (end >= 0) trail.list.length = end + 1;
      trail.dir = v.map((n) => n / Math.max(size, 1e-6)) as Triple;
      trail.peak = trail.along = size;
    } else {
      trail.along = Math.max(0, along);
      if (size > trail.peak) {
        trail.peak = size;
        if (size > 0.1) trail.dir = v.map((n) => n / size) as Triple; // 向きは、いちばん強いときに合わせる
      }
    }
    trail.rested = size < 0.1 ? trail.rested + dt : 0;
    // 走っていく波の先端の、あちこちから粒が噴き出す。強さと向きは、その振りのいちばん強いとき
    const now = trail.list[0];
    if (now && size > now.peak) {
      now.peak = Math.min(1, size);
      const k = clamp01((now.peak - GENTLE[0]) / (GENTLE[1] - GENTLE[0]));
      now.strong = k * k * (3 - 2 * k);
      now.dir = Math.atan2(v[1], v[0]);
      now.twist = trail === P.crests ? v[2] : 0;
    }
    // 音: ひと振りに 1 回。間引いた小さな波は、弱く。素早く回しただけのときは、波頭のほうで鳴らす
    const turning = trail === P.crests;
    if (now && !now.struck && now.peak > HEARD && (size > SURE || size < now.peak * STRUCK) && (!turning || Math.hypot(...P.v) < HEARD)) {
      now.struck = true;
      const strong = Math.min(1, Math.max(now.peak, Math.hypot(...(turning ? P.wantSpin : P.want)))), // 手は、もうここまで速くなっている
        big = now.gain === 1;
      const recoil = P.clock - P.struck < RECOIL;
      if (big && !recoil) P.struck = P.clock;
      if (!recoil) sound.impact(strong * (big ? 1 : 0.5), big && strong > GENTLE[0] + 0.1, now.cx / (worldW / 2));
    }
    for (const w of trail.list) if (w.jets) throwGrains(P, w, dt, run, trail === P.crests ? 1 : 0);
  }
  // 画面の場所 → 大地の上の場所(シェーダーの flatAt の逆)
  function toGround(x: number, y: number) {
    const c = 1 - ((y - FLOOR_Y) * (1 - FAR)) / SPAN;
    return { x: x / c, v: (1 / c - 1) / (1 / FAR - 1), h: heightNear(x, y) };
  }
  // 盛り上がる山のふもとから、外へ粒が飛び出す。山の上には出さない。高く速く盛り上がるほど多い
  function pushGrains(P: Person, M: Mound, grown: number) {
    const { crowd } = P;
    const thrown = spray.pour(grown * (1 - 0.97 * crowd), {
      front: (a) => {
        const r = M.R * (1 + 0.55 * Math.random()),
          x = M.x + Math.cos(a) * r,
          y = M.y + Math.sin(a) * r * SQUASH;
        return y < FLOOR_Y + 0.05 || y > TOP - 0.4 || Math.abs(x) > worldW * 0.6 ? null : toGround(x, y);
      },
      power: P.power,
      scale: runSmall(P),
      tone: P.tone,
    });
    sound.sparks(thrown);
  }
  function throwGrains(P: Person, w: Wave, dt: number, run: Run, kind: number) {
    const since = P.clock - w.at * STEP,
      crowd = P.crowd,
      small = mix(1, SMALL, crowd);
    if (since > 0.5) w.jets = null;
    if (!w.jets || w.peak < 0.15) return;
    const r = START_R * small * 0.85 + distance(Math.max(0, since), run) * runSmall(P);
    const front = (a: number) => {
      const g = grain[grainAt(w, Math.cos(a) * r, Math.sin(a) * r, r, mix(1, 0.3, crowd))],
        far = r / (1 + w.rough * g), // 乱れた先端の、本当の場所
        x = w.cx + Math.cos(a) * far,
        y = w.cy + Math.sin(a) * far * SQUASH;
      if (y < FLOOR_Y + 0.05 || y > TOP - 0.4 || Math.abs(x) > worldW * 0.6) return null;
      return toGround(x, y);
    };
    let thrown = 0;
    for (const J of w.jets)
      if (since >= J.from && since < J.from + J.time) thrown += spray.emit(J, { front, a: w.dir + J.turn * (Math.abs(w.twist) > 0.6 * w.peak ? 2.6 : 1), power: w.peak, twist: w.twist, amount: w.strong * (1 - 0.97 * crowd), dt, kind, since, scale: runSmall(P), tone: P.tone }); // ひねりは、全方向へ
    sound.sparks(thrown);
  }
  // 画面の場所 (x, y) の、大地のだいたいの高さ(シェーダーの heightAt を簡単にしたもの)
  function heightNear(x: number, y: number) {
    const i = clamp(Math.floor((x / (worldW * 1.1) + 0.5) * MAP_W), 0, MAP_W - 1),
      j = clamp(Math.floor(((y - FLOOR_Y) / SPAN) * MAP_H), 0, MAP_H - 1),
      o = (j * MAP_W + i) * 4,
      up = 1.9 * (1 - Math.exp(-map[o] / 1.9));
    return HEIGHT * up * (0.4 + 0.35 * up * up) + 0.8 * map[o + 1] + 2.6 * (1 - Math.exp(-map[o + 3] / 2.6));
  }
  // 中心から (x, y) の所を、波 w がいま通っているか。通っていれば、乱れを入れた距離と、高さの倍率を hit に入れる。
  // 波はひと振りごとに別々に走り、重なった所は足し合わせる(どちらかを選ぶと、途中で切れて段差になる)
  const JOIN = 0.025 / STEP; // ぼかす長さ(0.025 秒)。長いと、速い振りの波が細くなる
  const HOT = SNAP[0] / STEP,
    COOL = SNAP[1] / STEP;
  const hit = new Float64Array(3); // [乱れを入れた距離, 高さの倍率, 表の場所]。 配列にしておくと、場所ごとの計算が速い
  function grainAt(w: Wave, x: number, y: number, r: number, small: number) {
    const k = ((TONGUES * w.fine) / Math.max(r, 0.001) + 0.16 / small) * GRAIN_PER,
      gx = (x * k + GRAIN * 64 + w.x) | 0,
      gy = (y * k + GRAIN * 64 + w.y) | 0;
    return ((gy & (GRAIN - 1)) * GRAIN + (gx & (GRAIN - 1))) * 2;
  }
  function passing(w: Wave, x: number, y: number, r: number, now: number, delay: Float64Array, perRing: number, rings: number, small: number, echo: number) {
    // 向きごとに分かれた、外へのびる舌。進むにつれて、少しずつ形が変わる
    const o = grainAt(w, x, y, r, small),
      reached = r * (1 + w.rough * grain[o]),
      ringAt = (reached * perRing + 0.5) | 0;
    if (ringAt > rings) return false;
    const born = now - delay[ringAt]; // いまここを通っている所が、中心を出た時刻
    const since = born - w.at,
      left = w.end - born;
    if (since <= 0 || left <= 0) return false;
    hit[0] = reached;
    hit[2] = ringAt * 9;
    // 振りの始まりと終わりは、ごく短くぼかす(次の波との境目に、段差ができないように)
    // 先端が通ったら、すぐ引く
    const hot = HOT * (1 + WIDEN * delay[ringAt] * STEP);
    let high = since > hot ? Math.exp((hot - since) / COOL) : 1;
    if (echo > 0 && w.gain === 1 && since > hot) {
      const k = Math.cos(((since - hot * 0.5) * STEP * Math.PI * 2) / ECHO_EVERY);
      if (k > 0) high = Math.max(high, echo * k * k * Math.max(0, 1 - (since * STEP) / ECHO_LAST));
    }
    hit[1] = w.gain * w.strong * Math.min(1, since / JOIN) * Math.min(1, left / JOIN) * high * Math.max(0.04, 1 + w.tongue * grain[o + 1] * Math.min(1, r / small));
    return true;
  }

  // 新しい山を立てる。中心から少しずらすので、振るたびに違う所が盛り上がる
  function raise(P: Person, d: { x: number; y: number }) {
    const wild = Math.random() * Math.PI * 2;
    P.mounds.push({ land: pickLand(P), rise: 0, tall: 0, was: 0, R: 1, x: 0, y: 0, long: 0, axis: 0, twist: 0, lean: P.lean, dx: d.x * SCATTER[0] + Math.cos(wild) * SCATTER[1], dy: d.y * SCATTER[0] + Math.sin(wild) * SCATTER[1] });
    P.renewed = 0;
  }
  // ひと振りの始まりを見つけて、新しい山を生む: 止まっていた手が動いたとき、または、振りが折り返したとき
  function swing(P: Person, dt: number, s: number) {
    const pace = Math.hypot(...P.spin),
      turning = s < 0.15 && pace > s, // 振らずに、素早く回しているだけ
      [x, y, z] = turning ? P.spin : P.v,
      size = turning ? pace : s;
    P.renewed += dt;
    if (size > 0.12) {
      const d = { x: x / size, y: y / size, z: z / size, turning },
        o = P.stroke,
        start = !P.mounds.length || P.rested > 0.25,
        back = o && o.turning === turning && d.x * o.x + d.y * o.y + d.z * o.z < -0.3;
      if (start || back || !o) P.stroke = d;
      if (start || (back && P.renewed > RENEW)) raise(P, d);
      P.rested = 0;
    } else P.rested += dt;

    const small = mix(1, SMALL, P.crowd),
      now = P.mounds.at(-1);
    for (const M of P.mounds) if (M !== now) M.tall = M.tall * Math.exp(-dt / SINK) - 0.15 * dt; // 前の山は、その場で沈むだけ。だらだら残さず、きっちり平らになる
    P.mounds = P.mounds.filter((M) => M === now || M.tall > 0);
    if (!now) return;
    now.rise += (1 - now.rise) * ease(dt, GROW);
    now.tall = now.rise * P.glow * mix(REMAIN, 1, Math.pow(Math.min(1, P.power * 1.12), PUNCH)) * mix(1, 0.62, P.crowd);
    const grown = now.tall - now.was; // このコマで、どれだけ盛り上がったか
    now.was = now.tall;
    now.R = mix(SIZE[0], SIZE[1], P.power) * small;
    const wide = mix(...SIZE, 0.5) * small; // ずれる幅は、振りの強さで変えない(山が横すべりしないように)
    now.x = clamp(P.at.x + now.dx * wide, -worldW * 0.48, worldW * 0.48);
    now.y = clamp(P.at.y + now.dy * wide * SQUASH, FLOOR_Y + 0.4, 3.8);
    now.long = Math.min(1, Math.hypot(...P.along) * 2.5) * mix(1, 0.5, P.crowd); // 大勢のときは、広がりすぎて重くならないように
    now.axis = Math.atan2(P.along[1], P.along[0]) / 2;
    now.twist = P.angle.twist;
    // 盛り上がるときと、振っている間ずっと、いまの山のふもとから粒が出る
    // 弱い振りでは、ほとんど出ない
    const shed = P.power * P.power * (Math.max(0, grown) + POUR * P.power * now.tall * dt);
    if (shed > 0.002) pushGrains(P, now, shed);
  }

  function advance(P: Person, dt: number, moving: number) {
    P.quiet += dt;
    if (P.quiet > STALE) {
      P.want = [0, 0, 0];
      P.wantSpin = [0, 0, 0];
    }
    const k = ease(dt, 0.02);
    for (let i = 0; i < 3; i++) {
      P.v[i] += (P.want[i] - P.v[i]) * k;
      P.spin[i] += (P.wantSpin[i] - P.spin[i]) * k;
    }
    P.arm -= P.spin[2] * ARM_TURN * dt;
    P.spun = Math.hypot(...P.spin) > 0.02 ? 0 : P.spun + dt;
    const [x, y, z] = P.v,
      s = clamp01(Math.hypot(x, y, z)),
      force = Math.max(s, TURN_RISE * clamp01(Math.hypot(...P.spin)));
    P.still = Math.hypot(...P.want) < START && Math.hypot(...P.wantSpin) < START ? P.still + dt : 0;
    P.power += (force - P.power) * ease(dt, force > P.power ? GROW : CALM);
    const on = !P.gone && P.still < HOLD;
    P.glow += ((on ? 1 : 0) - P.glow) * ease(dt, on ? GROW : FADE);
    for (const key of ANGLES) P.angle[key] += (P.tilt[key] - P.angle[key]) * ease(dt, 0.04);
    // いちばん近い回り方で、向きを追いかける
    const same = P.facing.reduce((sum, n, i) => sum + n * P.wantFacing[i], 0) < 0 ? -1 : 1, turned = P.facing.map((n, i) => n + (P.wantFacing[i] * same - n) * ease(dt, 0.03)), whole = Math.hypot(...turned) || 1;
    P.facing = turned.map((n) => n / whole);
    P.lean.x = -P.angle.roll; // 右が下 = 右側が沈む
    P.lean.y = -P.angle.pitch;
    const fresh = ease(dt, 0.12) * Math.min(1, s * 2);
    P.along[0] += (x * x - y * y - P.along[0]) * fresh;
    P.along[1] += (2 * x * y - P.along[1]) * fresh;
    const wantCrowd = 1 - Math.exp(-Math.max(0, moving - 1) / CROWD);
    P.crowd = P.fresh ? wantCrowd : P.crowd + (wantCrowd - P.crowd) * ease(dt, 0.8);
    // 角度 → 盛り上がる場所。大勢のときは、自分の場所のまわりだけを動く
    const range = mix(1, 0.22, P.crowd),
      to = {
        x: clamp(P.home.x + P.angle.roll * MOVE[0] * worldW * range, -worldW * 0.47, worldW * 0.47),
        y: clamp(P.home.y + P.angle.pitch * MOVE[1] * range, FLOOR_Y + 0.4, 3.6),
      };
    if (P.fresh) P.at = { ...to };
    P.fresh = false;
    const go = ease(dt, FOLLOW),
      dx = (to.x - P.at.x) * go,
      dy = (to.y - P.at.y) * go;
    P.at.x += dx;
    P.at.y += dy;
    P.slide += (Math.hypot(dx, dy) / dt - P.slide) * ease(dt, 0.03);
    mark(P, P.waves, P.v, dt, RUN);
    mark(P, P.crests, P.spin, dt, CREST_RUN);
    swing(P, dt, s);
    P.clock += dt;
    const last = Math.floor(P.clock / STEP) + 1;
    for (let j = Math.max(0, P.step + 1, last - STEPS + 1); j <= last; j++) {
      P.past[(j % STEPS) * 2] = x;
      P.past[(j % STEPS) * 2 + 1] = y;
      P.leans[(j % STEPS) * 2] = P.lean.x;
      P.leans[(j % STEPS) * 2 + 1] = P.lean.y;
      P.facings.set(P.facing, (j % STEPS) * 4);
      P.turns.set([P.spin[0], P.spin[1], P.spin[2], P.arm], (j % STEPS) * 4);
    }
    P.step = last - 1; // 次の目盛りは、着くまで書き直す
  }

  // 中心からの距離ごとの、波と波頭の強さの表。距離 r には、r だけ走ってくる前の手の動きが届いている。
  // 場所ごとに計算すると、大勢のときに重いので、1 人につき 1 回だけ、距離の分だけ計算しておく
  const RINGS = 320,
    ring = new Float32Array((RINGS + 1) * 9); // 波 x, y / 波頭の向き x, y / 渦の強さ、渦の腕の角度 cos, sin / 傾き x, y
  // 山のふもとから外へ、どれだけ離れているか(ふもとの内側は 0。境目はなめらか)。small = 大勢のとき、山と一緒に縮む割合
  const SOFT = 0.3;
  const outside = (r: number, small: number) => SOFT * small * Math.log((1 + Math.exp((r / small - START_R) / SOFT)) / (1 + Math.exp(-START_R / SOFT)));
  // 走り出して t 秒後に、ふもとからどれだけ離れているか。弾けて飛び出し、減速し、残った勢いで抜けていく
  const distance = (t: number, [long, brake, cruise]: Run) => long * (1 - Math.exp(-t / brake)) + cruise * t;
  // その逆: out だけ離れた所へ届くまでの時間(STEP を 1 とする)。式では逆にできないので、はじめに表を作っておく
  const TABLE = 50; // 距離 1 あたりの目盛り
  const arrival = (run: Run) => {
    let t = 0;
    return Float32Array.from({ length: 40 * TABLE + 2 }, (_, i) => {
      while (distance(t, run) < i / TABLE) t += 0.0005;
      return t / STEP;
    });
  };
  const waveArrival = arrival(RUN),
    crestArrival = arrival(CREST_RUN);
  const travel = (out: number, table: Float32Array, small: number) => {
    const w = Math.min(40, out / small) * TABLE,
      i = w | 0;
    return mix(table[i], table[i + 1], w - i);
  };
  const runSmall = (P: Person) => mix(1, 0.55, P.crowd); // 大勢のとき、走る速さが縮む割合
  const waveDelay = new Float64Array(RINGS + 1), // 距離ごとの、届くまでの時間の表
    crestDelay = new Float64Array(RINGS + 1);
  function fillRings(P: Person, far: number, limit: number, reach: number, small: number, crests: boolean, rings: number) {
    const now = P.clock / STEP,
      waveHigh = WAVE * mix(1, 0.6, P.crowd),
      crestHigh = CREST * mix(1, 0.6, P.crowd),
      runs = runSmall(P),
      crestSmall = mix(1, 0.3, P.crowd);
    ring.fill(0);
    for (let k = 0; k <= rings; k++) {
      const r = (k / rings) * far,
        out = outside(r, small),
        end = clamp01((1 - r / limit) / 0.35), // 大勢のときだけ、途中で消える
        edge = Math.min(1, r / (START_R * small)) * end, // 山の中では控えめに(山がぐらぐらしないように)
        o = k * 9;
      // 波: 手が動いた側が持ち上がり、反対側が沈む。それが中心から外へ走っていく
      let ago = (waveDelay[k] = travel(out, waveArrival, runs)),
        back = now - ago;
      if (back > 0 && ago < STEPS - 3) {
        const n = Math.floor(back),
          a = (n % STEPS) * 2,
          b = ((n + 1) % STEPS) * 2,
          vx = mix(P.past[a], P.past[b], back - n),
          vy = mix(P.past[a + 1], P.past[b + 1], back - n),
          k1 = ((waveHigh * edge) / Math.sqrt(1 + out / reach)) / ((r + 0.6 * small) * Math.pow(Math.max(0.02, Math.hypot(vx, vy)), 0.35)); // 立ち上がりを鋭く
        ring[o] = vx * k1;
        ring[o + 1] = vy * k1;
        // 傾き: 片側が持ち上がり、反対側が沈む。そこを走っている波が生まれたときの傾きのまま
        const k2 = (LEAN * mix(1, 0.5, P.crowd) * edge) / Math.pow(1 + out / reach, LEAN_FAR) / (r + 0.6 * small);
        ring[o + 7] = mix(P.leans[a], P.leans[b], back - n) * k2;
        ring[o + 8] = mix(P.leans[a + 1], P.leans[b + 1], back - n) * k2;
      }
      if (!crests) continue;
      // 波頭: 回した瞬間の速さと向きのまま、外へ飛んでいく。ひねりは、回りながら水をまくように、渦の腕になる
      ago = crestDelay[k] = travel(out, crestArrival, runs);
      back = now - ago;
      if (back <= 0 || ago >= STEPS - 3) continue;
      const n = Math.floor(back),
        a = (n % STEPS) * 4,
        b = ((n + 1) % STEPS) * 4,
        T = P.turns,
        at = (c: number) => mix(T[a + c], T[b + c], back - n),
        right = at(0),
        away = at(1),
        flick = Math.hypot(right, away),
        twist = Math.abs(at(2));
      if (flick >= 0.01) {
        // 場所ごとの計算で 2 乗するので、ここでは平方根にしておく
        const high = Math.sqrt(crestHigh * edge * Math.pow(flick, CREST_PUNCH) * Math.pow(1 + out / (mix(...CREST_REACH, flick) * crestSmall), -0.8)) / (flick * (r + 0.25 * crestSmall));
        ring[o + 2] = right * high;
        ring[o + 3] = away * high;
      }
      if (twist >= 0.01) {
        ring[o + 4] = crestHigh * edge * Math.pow(twist, CREST_PUNCH) * Math.min(1, r / (0.5 * crestSmall)) * Math.pow(1 + out / (mix(...CREST_REACH, twist) * crestSmall), -0.8);
        ring[o + 5] = Math.cos(2 * at(3));
        ring[o + 6] = Math.sin(2 * at(3));
      }
    }
  }

  function dye(o: number, k: number, color: THREE.Color) {
    if (k < 0.01) return;
    tint[o] += color.r * k;
    tint[o + 1] += color.g * k;
    tint[o + 2] += color.b * k;
    tint[o + 3] += k;
  }
  // 大地を 3D で回す。中心からの距離ごとに、そこへ届いている手首の向きで回す
  const TURN_RINGS = 28, wheel = new Float32Array((TURN_RINGS + 2) * 10); // 回した後の、右・奥・上の向き(3 × 3)と、明るさ
  function stampTurn(P: Person) {
    const wide = mix(...TURN_WIDE, P.crowd), now = P.clock / STEP, color = toneColors[P.tone];
    let most = 0;
    for (let k = 0; k <= TURN_RINGS + 1; k++) {
      const share = Math.min(1, k / TURN_RINGS), out = clamp01((1 - share) / (1 - TURN_CORE)), back = Math.max(0, now - Math.min(STEPS - 3, travel(share * wide, waveArrival, runSmall(P)) * TURN_LATE)),
        n = Math.floor(back), a = (n % STEPS) * 4, b = ((n + 1) % STEPS) * 4, F = P.facings, part = back - n, q3 = mix(F[a + 3], F[b + 3], part), side = q3 < 0 ? -1 : 1,
        qx = mix(F[a], F[b], part) * side, qy = mix(F[a + 1], F[b + 1], part) * side, qz = mix(F[a + 2], F[b + 2], part) * side,
        sin = Math.sqrt(qx * qx + qy * qy + qz * qz), one = sin > 1e-5 ? 1 / sin : 0, x = qx * one, y = qy * one, z = qz * one, asked = 2 * Math.atan2(sin, Math.abs(q3)) * mix(1, TURN_AWAY, clamp01(-x)), full = out * out * (3 - 2 * out) * P.glow,
        angle = (asked / (1 + (asked / TURN_FULL) ** 4) ** 0.25) * full, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
      const o = k * 10;
      wheel[o] = t * x * x + c;
      wheel[o + 1] = t * x * y - s * z;
      wheel[o + 2] = t * x * z + s * y;
      wheel[o + 3] = t * x * y + s * z;
      wheel[o + 4] = t * y * y + c;
      wheel[o + 5] = t * y * z - s * x;
      wheel[o + 6] = t * x * z - s * y;
      wheel[o + 7] = t * y * z + s * x;
      wheel[o + 8] = t * z * z + c;
      wheel[o + 9] = full * clamp01(asked / 0.6);
      most = Math.max(most, angle);
    }
    if (most < 0.01) return;
    const dx = (worldW * 1.1) / TURN_W, dy = SPAN / TURN_H, { x: cx, y: cy } = P.at,
      x0 = Math.max(0, Math.ceil((cx - wide + worldW * 0.55) / dx - 0.5)), x1 = Math.min(TURN_W - 1, Math.floor((cx + wide + worldW * 0.55) / dx - 0.5)),
      y0 = Math.max(0, Math.ceil((cy - wide * SQUASH - FLOOR_Y) / dy - 0.5)), y1 = Math.min(TURN_H - 1, Math.floor((cy + wide * SQUASH - FLOOR_Y) / dy - 0.5));
    const at = (o: number, i: number, k: number) => wheel[o + i] + (wheel[o + 10 + i] - wheel[o + i]) * k;
    for (let j = y0; j <= y1; j++) {
      const y = (FLOOR_Y + (j + 0.5) * dy - cy) / SQUASH;
      for (let i = x0; i <= x1; i++) {
        const x = (i + 0.5) * dx - worldW * 0.55 - cx, r = (Math.sqrt(x * x + y * y) / wide) * TURN_RINGS;
        if (r >= TURN_RINGS) continue;
        const w = (r | 0) * 10, k = r - (r | 0), o = (j * TURN_W + i) * 4, lit = at(w, 9, k);
        turnMap.now[o] += (at(w, 0, k) - 1) * x + at(w, 1, k) * y;
        turnMap.now[o + 1] += at(w, 3, k) * x + (at(w, 4, k) - 1) * y;
        turnMap.now[o + 2] += at(w, 6, k) * x + at(w, 7, k) * y;
        turnMap.now[o + 3] = Math.max(turnMap.now[o + 3], lit);
        uprightMap.now[o] += at(w, 2, k);
        uprightMap.now[o + 1] += at(w, 5, k);
        uprightMap.now[o + 2] += at(w, 8, k) - 1;
        const m = (j * 2 * MAP_W + i * 2) * 4;
        const much = lit * 0.4, red = color.r * much, green = color.g * much, blue = color.b * much;
        if (much < 0.02) continue;
        for (let p = m; p <= m + MAP_W * 4; p += MAP_W * 4) {
          tint[p] += red; tint[p + 1] += green; tint[p + 2] += blue; tint[p + 3] += much;
          tint[p + 4] += red; tint[p + 5] += green; tint[p + 6] += blue; tint[p + 7] += much;
        }
      }
    }
  }
  // その人の山と波を、地図に足す
  function stamp(P: Person) {
    const color = toneColors[P.tone];
    stampTurn(P);
    for (const M of P.mounds) stampMound(M, color);
    const small = mix(1, SMALL, P.crowd),
      reach = REACH * mix(1, 0.2, P.crowd),
      limit = P.crowd <= CROWD_FAR[0] ? Infinity : CROWD_FAR[1] / Math.max(0.1, (P.crowd - CROWD_FAR[0]) / (1 - CROWD_FAR[0]));
    // 波の中心から、画面のいちばん遠い角まで
    let corner = 0;
    for (const list of [P.waves.list, P.crests.list]) for (const w of list) corner = Math.max(corner, Math.hypot(worldW * 0.52 + Math.abs(w.cx), Math.max(w.cy - FLOOR_Y, TOP - w.cy) / SQUASH));
    if (!corner) return;
    const far = Math.min(limit, corner * (1 + ROUGH)),
      crests = P.spun < travel(far, crestArrival, runSmall(P)) * STEP + 0.3; // 波頭が残っている間だけ計算する
    const rings = Math.min(RINGS, Math.ceil(far / 0.04)); // 地図のマスより細かければ足りる
    fillRings(P, far, limit, reach, small, crests, rings);
    const now = P.clock / STEP,
      rough = mix(1, 0.3, P.crowd),
      perRing = rings / far,
      dx = (worldW * 1.1) / MAP_W,
      dy = SPAN / MAP_H,
      gone = HOT * (1 + WIDEN * Math.min(waveDelay[rings], STEPS) * STEP) + COOL * 3.5, // 先端が通って、平らに戻るまで
      echo = ECHO * Math.max(0, 1 - 3 * P.crowd); // 大勢のときは、跡は出さない(4 人くらいから 0)
    // 波は 1 つずつ、生まれた場所を中心に広がる。先端が通っている輪の帯だけを見る(大勢でも軽いように)
    const each = (list: Wave[], delay: Float64Array, isCrest: boolean) => {
      for (const w of list) {
        const trace = isCrest ? 0 : echo,
          age = now - w.at,
          done = now - Math.min(w.end, w.at + (trace > 0 ? Math.max(gone, ECHO_LAST / STEP) : gone)); // これより早く届いた所は、もう通り過ぎた
        if (w.gain <= 0.1 || age <= 0 || done >= delay[rings]) continue;
        let a = 0,
          b = rings;
        while (a < rings && delay[a] < done) a++;
        while (b > 0 && delay[b] > age) b--;
        // 乱れの幅(先に走る舌と、遅れる所)の分だけ、広く見る
        const from = Math.max(0, a - 1) / perRing / (1 + w.rough),
          to = Math.min(far, (b + 1) / perRing / (1 - w.rough)),
          y0 = Math.max(0, Math.ceil((w.cy - to * SQUASH - FLOOR_Y) / dy - 0.5)),
          y1 = Math.min(MAP_H - 1, Math.floor((w.cy + to * SQUASH - FLOOR_Y) / dy - 0.5));
        for (let j = y0; j <= y1; j++) {
          const y = (FLOOR_Y + (j + 0.5) * dy - w.cy) / SQUASH,
            wide = Math.sqrt(Math.max(0, to * to - y * y)),
            skip = from * from > y * y ? Math.sqrt(from * from - y * y) : 0, // 内側は、もう平ら
            x0 = Math.max(0, Math.ceil((w.cx - wide + worldW * 0.55) / dx - 0.5)),
            x1 = Math.min(MAP_W - 1, Math.floor((w.cx + wide + worldW * 0.55) / dx - 0.5)),
            jump = Math.floor((w.cx + skip + worldW * 0.55) / dx - 0.5);
          for (let i = x0; i <= x1; i++) {
            const x = (i + 0.5) * dx - worldW * 0.55 - w.cx;
            if (skip && x > -skip && x < skip && i < jump) {
              i = jump - 1;
              continue;
            }
            const r = Math.sqrt(x * x + y * y);
            if (!passing(w, x, y, r, now, delay, perRing, rings, rough, trace)) continue;
            const o = (j * MAP_W + i) * 4,
              c = hit[2],
              lift = hit[1];
            if (!isCrest) {
              const high = (((ring[c] + ring[c + 7]) * x + (ring[c + 1] + ring[c + 8]) * y) * (r > 0 ? hit[0] / r : 1)) * lift; // 表は、乱れを入れた距離での強さ
              map[o + 1] += high;
              dye(o, Math.abs(high), color);
              continue;
            }
            const ahead = ((ring[c + 2] * x + ring[c + 3] * y) * hit[0]) / Math.max(r, 0.001); // 回した向きの側だけ
            const before = map[o + 3];
            if (ahead > 0) map[o + 3] += ahead * ahead * lift;
            if (ring[c + 4] > 0 && r > 0) {
              const blade = 0.5 + (0.5 * ((x * x - y * y) * ring[c + 5] + 2 * x * y * ring[c + 6])) / (r * r); // 腕の向きとの近さ
              map[o + 3] += ring[c + 4] * blade * blade * blade * lift;
            }
            dye(o, map[o + 3] - before, color);
          }
        }
      }
    };
    each(P.waves.list, waveDelay, false);
    if (crests) each(P.crests.list, crestDelay, true);
  }
  // 地図のうち、at から横 wide・縦 high までのマスを順に見る(x, y = at からの距離。斜めから見た分は戻してある)
  function around(at: Spot, wide: number, high: number, visit: (x: number, y: number, o: number) => void) {
    const dx = (worldW * 1.1) / MAP_W,
      dy = SPAN / MAP_H,
      x0 = Math.max(0, Math.floor((at.x - wide + worldW * 0.55) / dx)),
      x1 = Math.min(MAP_W - 1, Math.ceil((at.x + wide + worldW * 0.55) / dx)),
      y0 = Math.max(0, Math.floor((at.y - high * SQUASH - FLOOR_Y) / dy)),
      y1 = Math.min(MAP_H - 1, Math.ceil((at.y + high * SQUASH - FLOOR_Y) / dy));
    for (let j = y0; j <= y1; j++) {
      const y = (FLOOR_Y + (j + 0.5) * dy - at.y) / SQUASH;
      for (let i = x0; i <= x1; i++) visit((i + 0.5) * dx - worldW * 0.55 - at.x, y, (j * MAP_W + i) * 4);
    }
  }
  const HILL = Float32Array.from({ length: 1001 }, (_, i) => Math.exp((-i / 200) * 1.1)); // 山のすそ野の形
  // cos と sin の表(0〜20 ラジアン)。場所ごとに計算すると重い
  const COS = Float32Array.from({ length: 2001 }, (_, i) => Math.cos(i / 100)),
    SIN = Float32Array.from({ length: 2001 }, (_, i) => Math.sin(i / 100));
  function stampMound({ x: cx, y: cy, R, tall, long, axis, twist, land, lean }: Mound, { r, g, b }: THREE.Color) {
    const ax = Math.cos(axis),
      ay = Math.sin(axis),
      sx = 1 / (R * (1 + STRETCH * long)),
      sy = 1 / (R * (1 - STRETCH * 0.5 * long));
    const swirl = SPIRAL * Math.abs(twist),
      side = Math.sign(twist),
      wind = 500 / R,
      leanX = (lean.x * HILL_LEAN) / R,
      leanY = (lean.y * HILL_LEAN) / R;
    // 見えないほど低いすそ野は、計算しない(沈みかけの山ほど、狭い範囲ですむ)
    const end = Math.min(5, Math.log(Math.max(1.001, tall / 0.007)) / 1.1),
      wide = Math.sqrt(end * ((ax * ax) / (sx * sx) + (ay * ay) / (sy * sy))),
      deep = Math.sqrt(end * ((ay * ay) / (sx * sx) + (ax * ax) / (sy * sy)));
    around({ x: cx, y: cy }, wide, deep, (x, y, o) => {
      const u = (x * ax + y * ay) * sx,
        v = (y * ax - x * ay) * sy,
        q = u * u + v * v;
      if (q >= end) return;
      let up = HILL[(q * 200) | 0];
      if (swirl > 0.015 && q > 0) {
        // sin(2 × 方角 + 巻き) を、方角を求めずに計算する
        const rr = x * x + y * y,
          a = Math.min(2000, (Math.sqrt(rr) * wind) | 0);
        up *= 1 + (swirl * Math.min(1, q * 3) * (2 * x * y * COS[a] + (x * x - y * y) * side * SIN[a])) / rr;
      }
      const high = 1 + leanX * x + leanY * y; // 傾きの、持ち上がる側が高い
      up *= high < 0.04 ? 0.04 : high > 2.3 ? 2.3 : high;
      map[o] += tall * up;
      peaks[o + land] += tall * up;
      const k = tall * up;
      tint[o] += r * k;
      tint[o + 1] += g * k;
      tint[o + 2] += b * k;
      tint[o + 3] += k;
    });
  }

  // 描いている球の通った所を、しばらく静かにする
  function yieldTo(heads: { pos: Spot }[], dt: number) {
    if (heads.length) hushed = HUSH_BACK * 5;
    else hushed -= dt;
    if (hushed <= 0) return void hush.fill(0);
    const keep = Math.exp(-dt / HUSH_BACK),
      dx = (worldW * 1.1) / MAP_W,
      dy = SPAN / MAP_H,
      far = HUSH * 1.9,
      soon = ease(dt, 0.08);
    for (let i = 0; i < hush.length; i++) hush[i] *= keep;
    for (const { pos } of heads) {
      const cx = (pos.x + worldW * 0.55) / dx,
        cy = (pos.y - FLOOR_Y) / dy;
      for (let j = Math.max(0, Math.floor(cy - far / dy)); j <= Math.min(MAP_H - 1, cy + far / dy); j++)
        for (let i = Math.max(0, Math.floor(cx - far / dx)); i <= Math.min(MAP_W - 1, cx + far / dx); i++) {
          const x = ((i + 0.5 - cx) * dx) / HUSH,
            y = ((j + 0.5 - cy) * dy) / HUSH,
            o = j * MAP_W + i,
            seedAt = ((j & (GRAIN - 1)) * GRAIN + (i & (GRAIN - 1))) * 2,
            to = Math.exp(-(x * x + y * y) * (1 + HUSH_ROUGH * grain[seedAt]));
          if (to > hush[o]) hush[o] += (to - hush[o]) * soon;
        }
    }
  }

  function update(dt: number, { pixelsPerUnit = 200, heads = [] }: { pixelsPerUnit?: number; heads?: { pos: Spot }[] } = {}) {
    uniforms.uPx.value = pixelsPerUnit;
    let moving = 0;
    for (const P of people.values()) if (!P.gone && P.still < HOLD) moving++;
    if (heads.length || hushed > 0) {
      yieldTo(heads, dt);
      dirty = true;
    }
    spray.update(dt);
    renewLands();
    drawLand();
    if (!people.size && !dirty) return; // 誰も振っていなければ、地図はそのまま(平ら)
    dirty = people.size > 0 || hushed > 0;
    map.fill(0);
    peaks.fill(0);
    tint.fill(0);
    turnMap.now.fill(0);
    uprightMap.now.fill(0);
    for (const [id, P] of [...people]) {
      advance(P, dt, moving);
      if (P.glow < 0.004 && (P.gone || P.still >= HOLD)) people.delete(id);
      else stamp(P);
    }
    const toHalf = THREE.DataUtils.toHalfFloat;
    for (let i = 0; i < map.length; i += 4) {
      for (let j = 0; j < 4; j++) {
        const m = j === 2 ? hush[i >> 2] : map[i + j],
          k = peaks[i + j];
        half[i + j] = m ? toHalf(m) : 0;
        peaksHalf[i + j] = k ? toHalf(k) : 0;
        tintHalf[i + j] = tint[i + j] ? toHalf(tint[i + j]) : 0;
      }
    }
    for (const m of [turnMap, uprightMap]) {
      for (let i = 0; i < m.now.length; i++) m.half[i] = m.now[i] ? toHalf(m.now[i]) : 0;
      m.tex.needsUpdate = true;
    }
    mapTex.needsUpdate = peaksTex.needsUpdate = tintTex.needsUpdate = true;
  }
  function resize(w: number) {
    worldW = uniforms.uW.value = w;
    stale = true;
  }
  function clear() {
    people.clear();
    spray.clear();
    dirty = true;
  }
  // 振っている人の勢いの合計と、人数
  function motion() {
    let activity = 0,
      moving = 0;
    const quakes: Quake[] = [];
    for (const P of people.values()) {
      activity += P.power;
      if (P.power > START) moving++;
      if (P.mounds.length) quakes.push(Object.assign(P.quake, { fast: clamp01((P.slide - QUAKE[0]) / (QUAKE[1] - QUAKE[0])) * P.glow, x: clamp(P.at.x / (worldW / 2), -1, 1) }));
    }
    return { activity, moving, quakes };
  }
  return { group, hear, leave, update, resize, clear, motion, count: () => people.size, grains: () => spray.count() };
}
