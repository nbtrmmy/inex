import * as THREE from 'three';
import type { Shake } from '../../shared/protocol.ts';
import { createSpray, makeJets, type Jet, type Run } from './shake-spray.ts';
import type { Quake, Sound } from './sound.ts';
import { toneColors, toneOf } from './tones.ts';
import { DENTS, GROUND, HEIGHT, PLACE, gridOf } from './ground.ts';
import { FLOOR_Y, PLANE, PROJECT, WORLD_H, distanceAt, distanceOf, clamp, clamp01, f, footAt, mix, rowOf, scaleAt, sizeAt, smooth } from './world.ts';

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
const ROWS = 620, // 粒の行の数(手前から地平線まで)
  COLUMN = 0.00175; // 粒の横の間隔(画面の幅に対する割合)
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
const SIZE = [2.0, 4.1] as const; // 山の広がり(半径)[弱い, 強い]
const STRETCH = 0.6; // 振った向きへ、山が長くなる割合
const MOVE = 0.31; // 傾けたとき、山が横へ動く幅(画面の幅に対する割合)
const MOVE_EDGE = 0.42; // 大きく傾けるほど、さらに足す幅。8 割ほど傾ければ、画面の端まで届く(真ん中のあたりの動き方は、ほとんど変わらない)
const MOVE_MOST = 0.47; // 山の頂上が、ここまで行く(0.46 が、画面の端)
const MOVE_CROWD = 0.6; // 大勢のときの、左右に動く幅(1 人のときに対する割合)
const PLACES = [0.78, 4.2] as const; // 山が立てる、いちばん手前と、いちばん奥。スマホを立てて振ると手前、寝かせて振ると奥(重力で決まる。motion.ts の away)
const APART = 0.6; // 大勢のとき、同じ角度でも、人ごとに前後へずれる幅(重なって 1 つの山にならないように)
const FOLLOW = 0.07; // 傾きについていく速さ(秒)。動くのは、いま振っている山だけ
const SPIRAL = 1; // ひねったとき、尾根が渦を巻く強さ
const WAVE = 0.95; // 大地を走る波の高さ
// スマホの面が、そのまま大地の面になる(手元の輪と同じ)。手首を返すと、粒の大地が 3D で回る。中心は、いまの手首の向き。
// 外側ほど、少し前の向きになるので、返している間は、大地が中心から外へねじれていく。山も一緒に傾く
const TURN_WIDE = [7.8, 2.1] as const; // 回る範囲の半径 [1 人, 大勢]
const TURN_CORE = 0.35; // そのうち、手首の向きそのままに回る所の割合。外は、だんだん平らな大地へつながる
const TURN_LATE = 2; // 外側の遅れ(走る波が届く時間の何倍か)。大きいほど、よくねじれる
const TURN_FULL = 1.15; // いちばん大きい角度(ラジアン)。これより立てると、板が真横から見えて、粒が消える
const TURN_AWAY = 0.12; // 奥へ倒すときは、角度をこの割合まで抑える。大きいと、板の手前が持ち上がり、奥が沈んで、奥の山を打ち消す
const TURN_LIGHT = 1.0; // 回っている大地の明るさ
const TURN_W = 96, TURN_H = 56; // 地図(MAP)のちょうど半分
// 走る波にも、傾きが残る。右へ傾けると、右側が沈み、左側が持ち上がる
const LEAN = 1.6; // 走る波の、持ち上がる側の高さ。波は、生まれた瞬間の傾きのまま走るので、手首を返しながら振ると、波がねじれる
const LEAN_FAR = 0.25; // 遠くまで走る間の、傾きの減り方(0 = 減らない)
const HILL_LEAN = 0.5; // 山が、いまの傾きにつれて片側へ高くなる割合
const LEAN_AWAY = 0.12; // 奥へ倒したときの、山と波の傾きの割合(大きいと、手前が持ち上がって、奥が沈む)
const ECHO = 0.45; // 波のうしろに続く、手の動きの跡(手元の輪の列)の高さ。0 = なし
const ECHO_EVERY = 0.07; // その間隔(秒)
const ECHO_LAST = 0.32; // 続く長さ(秒)。長いと、波が重なってごちゃつく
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
const RIDGE_LIGHT = 2.6; // 山の尾根の光。描いた線や声の縁と並んでも、負けないように
const WAVE_LIGHT = 1.5; // 走る波の、先端の光
const CREST_LIGHT = 1.1; // 波頭そのものの明るさ(影の側へ飛んでも見えるように)
const FAR_GRAIN = 2.2; // 奥の山の粒を、どれだけ大きくするか
const FAR_MOST = 0.8; // 奥の山の、1 粒の明るさの上限
const FAR_FILL = 0.34; // 奥の山の、影の側にも残す明るさ(山が 1 つのかたまりに見えるように)
const FAR_LIGHT = 1.6; // 遠くで盛り上がった所に、どれだけ光を足すか(奥へ倒した人の山も、色が見えるように)
const REST = 0.3; // 誰も振っていないときの、粒の明るさ
const GAIN = 3.8; // 隆起した所の明るさ
const GLOW_MAX = 1.15; // 1 粒の明るさの上限。1 を超えた分だけ、にじんで光る。大きいと、振りの光だけが目立ちすぎる
const DENT_LIGHT = 2.3; // 水面の谷の壁の明るさ
const DENT_TONE = 0.7; // 谷の壁の、落とした人の色の濃さ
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
const DROWNED = 0.16; // 水の中に沈んでいる粒の明るさ(水の上に対する割合)
const GRAIN_SIZE = 0.0172; // 大地の粒の大きさ
const POUR = 2.2; // 振っている間、山のふもとから出続ける粒の多さ(1 = 1 秒に、山が 1 回盛り上がる分)
const TONE_GAIN = 1.5; // その人の色の粒の明るさ(白い粒と、同じ強さに見えるように)
const SMALL = 0.34; // 大勢のとき、山の広がりが何倍まで小さくなるか(全員同じ)
const CROWD = 6; // 何人くらいから小さくなるか(大きいほどゆっくり)

// 描いた線が、真下の地面に落とす光と、刻む溝。どちらも画面の座標の地図に描く
const TRAIL = 1.15; // 光の広さ(線の太さの倍率が掛かる)。線の輝きの外まで届く広さ
const TRAIL_LIGHT = 9; // 明るさ
const TRAIL_LIFE = 1.2; // 線が通ったあと、暗くなる速さ(秒)
const TRAIL_W = 80,
  TRAIL_H = 37; // やわらかい光なので、粗くてよい
const CUT_WIDE = 0.16; // 溝の幅(半分。線の太さの倍率が掛かる)
const CUT_LIFE = [2.3, 3.6] as const; // 溝が [閉じ始める, 閉じきる] までの秒数。線(ENGRAVE_LIFE)より少し長く残る
const CUT_LIGHT = 16; // 溝の、光の当たる側の縁の明るさ
const CUT_TONE = 0.65; // 溝の縁に残る、その人の色の濃さ
const CUT_DARK = 0.8; // 溝の底の暗さ
const CUT_W = 448,
  CUT_H = 208;
const MAP_W = 192,
  MAP_H = 112;
const LAND_W = 1360,
  LAND_H = 920; // 地形を描いておく絵の細かさ
const DRIFT = [0.55, 0.16] as const; // 目がゆっくり動く幅 [横, 縦]。手前の岩ほど大きくずれて見えて、奥行きが分かる
const LANDS = 3; // 山に使う地形の数
const STEP = 0.016; // 手の動きの記録の間隔(秒)
const STEPS = 160; // 約 2.6 秒。いちばん遅い波が、端に届くまでより長く

const ease = (dt: number, secs: number) => 1 - Math.exp(-dt / secs);

// 地形を 4 枚、あらかじめ絵に描いておく(R, G, B = 山に使う地形, A = いつもの平らな大地)。種を替えると、別の地形になる
const LAND_VERT = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const LAND_FRAG = /* glsl */ `
  ${PROJECT}
  varying vec2 vAt;
  uniform vec2 uSeeds[4];
  float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float noise(vec2 p) {
    vec2 i = floor(p), q = p - i, w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), w.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), w.x), w.y);
  }
  // 動かない地形: とがった尾根が、大きいものから小さいものへ重なる
  // 遠くでは、粒の並びより細かくなる起伏は入れない(ちらついて見える)。coarse = そこでの粒の行の間隔
  float land(vec2 g, vec2 seed, float fine, float coarse) {
    vec2 p = g * fine + 40.0 + seed;
    p += (vec2(noise(p * 0.8 + 7.0), noise(p * 0.8 + 19.0)) - 0.5) * 1.1;
    float sum = 0.0, amp = 0.62, keep = 1.0;
    for (int i = 0; i < 4; i++) {
      float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
      n *= n;
      float seen = 1.0 - smoothstep(0.22, 0.5, fine * coarse);
      sum += mix(0.4, n, seen) * amp * keep;
      fine *= 2.0;
      keep = clamp(n * 1.5, 0.0, 1.0);
      amp *= 0.46;
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.7;
    }
    return sum;
  }
  void main() {
    float q = distanceOf(vAt.y), coarse = (distanceOf(vAt.y + ${f(1 / ROWS)}) - q) * ${f(PLANE)};
    vec2 g = vec2((vAt.x - 0.5) * uW * 1.1 * q, (q - 1.0) * ${f(PLANE)});
    gl_FragColor = vec4(land(g, uSeeds[0], ${f(LAND_FINE)}, coarse), land(g, uSeeds[1], ${f(LAND_FINE)}, coarse), land(g, uSeeds[2], ${f(LAND_FINE)}, coarse), land(g, uSeeds[3], 0.34, coarse));
  }
`;

const VERT = /* glsl */ `
  ${GROUND}
  ${PLACE}
  attribute vec4 aSeed; // w = 遠くで薄れる列
  varying float vA;
  varying vec3 vTone;
  void main() {
    vA = 0.0; vTone = vec3(0.95);
    vec2 g = vec2(position.x * uW, position.y);
    float h = heightAt(g), top = ridge;
    float gap = 0.09 * max(1.0, g.y * 0.8);
    vec2 slope = vec2(heightAt(g + vec2(gap, 0.0)) - h, heightAt(g + vec2(0.0, gap * ${f(1 / PLANE)})) - h) / gap;
    vec3 n = normalize(vec3(-slope, 1.0));
    vec4 m = feel(g, texture2D(uLand, cell(g)).a);
    float crest = crestOf(m);
    vec3 w = raise(g, h);
    vec3 half_ = vec3(0.0, 0.0, 1.0) + upright; // 斜面の向きも、大地と一緒に傾ける
    n = n - half_ * dot(half_, n) / (1.0 + upright.z) + 2.0 * n.z * upright;
    float up = smoothstep(0.02, 0.5, m.x), run = min(1.0, max(m.y, -0.4 * m.y) * 1.8); // 沈んだ側は、暗く
    // 左上からの光。山の片側が光り、反対側は影になる
    float light = pow(max(0.0, dot(n, normalize(vec3(-0.62, 0.35, 0.62)))), 2.2);
    float still = mix(light, max(light, 0.4), smoothstep(0.0, 0.06, m.x + abs(m.y) + crest + m.z + turnLit)); // 動いている所のまわりに、暗い輪を作らない
    vA = ${f(REST)} * (0.45 + 1.1 * still) * (1.0 - ${f(HUSH_DARK)} * m.z) + (${f(GAIN)} * up * (0.03 + 0.72 * light + 0.3 * smoothstep(1.5, 4.5, h)) + ${f(RIDGE_LIGHT)} * up * top * smoothstep(0.5, 2.6, h) * (0.35 + 0.65 * light) + ${f(WAVE_LIGHT)} * run * (0.25 + 0.75 * light) + ${f(TURN_LIGHT)} * turnLit * (0.13 + light) + min(1.0, crest * crest * 1.5) * (${f(CREST_LIGHT)} + 1.1 * light)) * (1.0 - 0.5 * m.z);
    vec4 trail = texture2D(uTrail, onScreen(spot)); // 線が落とす光(その人の色)
    vA += ${f(TRAIL_LIGHT)} * trail.a * (0.3 + light) * mix(0.3, 1.0, smoothstep(1.2, 3.2, w.y)); // 手前は粒が密なので、控えめに
    // 溝: 底は暗く、光の当たる側の壁は明るい
    float deep = cutAt(spot) * carved;
    vec2 wall = vec2(cutAt(spot + vec2(0.05, 0.0)) - cutAt(spot - vec2(0.05, 0.0)), cutAt(spot + vec2(0.0, 0.05)) - cutAt(spot - vec2(0.0, 0.05)));
    vA *= 1.0 - ${f(CUT_DARK)} * smoothstep(0.35, 0.9, deep);
    vA += ${f(CUT_LIGHT)} * carved * (max(0.0, dot(wall, vec2(-0.55, 0.83))) + 0.35 * length(wall)) * mix(0.5, 1.0, smoothstep(1.2, 3.2, w.y));
    vA *= (0.55 + 0.9 * aSeed.x) * aSeed.w;
    vA *= mix(${f(DROWNED)}, 1.0, smoothstep(-0.12, 0.03, w.z) * (1.0 - dented)); // 水の中は、暗い
    // 水面の谷: 向こう側の壁は明るく、手前の壁と底は暗い
    vec3 fallen = dentTone;
    if (dented > 0.0) {
      vec2 down = vec2(dentAt(w.xy + vec2(0.12, 0.0)) - dent, dentAt(w.xy + vec2(0.0, 0.01)) - dent) / 0.12; // 奥行きは 0.01 × 遠さの単位(12)
      vec3 face = normalize(vec3(down, 1.0));
      float steep = min(1.0, length(down) * 1.2);
      vA += ${f(DENT_LIGHT)} * dented * steep * (0.05 + pow(max(0.0, dot(face, normalize(vec3(0.45, -0.75, 0.35)))), 2.0)) * mix(1.0, 0.16, smoothstep(0.35, 2.1, dent)) * (0.55 + 0.9 * aSeed.x);
    }
    if (uFlip > 0.5) vA *= step(0.0, w.z); // 水に映るのは、水の上に出ている所だけ
    vec4 tint = texture2D(uTint, cell(g)); // 盛り上げた人の色 × 高さ
    vTone = mix(vTone, tint.rgb / max(tint.a, 0.001) * ${f(TONE_GAIN)}, min(1.0, ${f(TONE_MIX)} + 0.2 * top * up) * smoothstep(0.02, 0.5, tint.a));
    vTone = mix(vTone, trail.rgb / max(trail.a, 0.001) * ${f(TONE_GAIN)}, max(min(0.9, trail.a * 1.6), ${f(CUT_TONE)} * min(1.0, 3.0 * length(wall)) * carved * step(0.002, trail.a)));
    vTone = mix(vTone, fallen * ${f(TONE_GAIN)}, ${f(DENT_TONE)} * dented);
    float faraway = smoothstep(0.02, 0.4, tint.a) * smoothstep(1.5, 3.4, w.y); // 奥で盛り上がった山。粒が高く引き伸ばされてまばらになるので、大きくする
    float size = uPx * ${f(GRAIN_SIZE)} / w.y * (1.0 + ${f(FAR_GRAIN)} * faraway) * (0.9 + 0.2 * aSeed.z + 0.3 * up + 0.6 * trail.a + 0.9 * min(1.0, 2.0 * length(wall)) * carved);
    gl_PointSize = max(1.0, size);
    vA *= min(1.0, size) * mix(0.42, 1.0, smoothstep(0.55, 1.5, w.y)) * (1.0 + (1.1 + ${f(FAR_LIGHT)} * smoothstep(0.02, 0.5, tint.a)) * smoothstep(1.6, 4.0, w.y)); // 手前は粒が大きく重なるので抑え、奥は小さくて暗くなるので足す
    vA = mix(vA, clamp(vA * 1.5, ${f(FAR_FILL)} * smoothstep(0.03, 0.4, m.x) * (0.4 + 0.6 * aSeed.x), ${f(FAR_MOST)}), faraway); // 明るすぎると、その人の色が白く飛ぶ
    gl_Position = place(w, 1.0);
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
  ${PLACE}
  void main() {
    vec2 g = vec2(position.x * uW, position.y);
    float h = heightAt(g);
    gl_Position = place(raise(g, h - 0.05 * max(1.0, g.y)), 1.012);
  }
`;

type Triple = [number, number, number];
interface Spot {
  x: number;
  y: number;
}
// 大地の上の場所。x = 横, z = 線と声の面から奥へ, k = そこでの大きさの倍率(奥ほど大きい)
interface Site {
  x: number;
  z: number;
  k: number;
}
const siteOf = (x: number, q: number): Site => ({ x: x * q, z: (q - 1) * PLANE, k: scaleAt(q) });

// 山
interface Mound {
  land: number; // どの地形か
  rise: number;
  dx: number;
  dy: number;
  tall: number;
  was: number; // 前のコマの高さ
  R: number;
  at: Site;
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
  c: Site; // 場所は、生まれたときのまま動かない
  pan: number; // 画面の左右の場所(-1〜1)。音に使う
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

const ANGLES = ['roll', 'pitch', 'twist', 'away'] as const;
type Angles = Record<(typeof ANGLES)[number], number>;
// 向きが届かないとき(マウスで試すとき)は、角度から作る
function facingFrom({ roll, pitch, twist }: Omit<Angles, 'away'>) {
  const v = [-0.7 * pitch, 0.75 * roll, -1.1 * twist], a = Math.hypot(...v);
  return a < 1e-4 ? [0, 0, 0, 1] : [...v.map((n) => (n / a) * Math.sin(a / 2)), Math.cos(a / 2)];
}

interface Person {
  home: Spot; // 画面の場所
  at: { x: number; far: number }; // いまの中心 [画面の横の場所, 遠さの対数]
  site: Site; // その、大地の上の場所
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

// 描いている線の、この 1 コマで進んだ分
export interface Mark {
  from: { x: number; y: number };
  to: { x: number; y: number };
  color: { r: number; g: number; b: number };
  wide: number; // 線の太さ。0 = 溝は彫らない
}
export function createShakeField({ worldW, renderer, sound }: { worldW: number; renderer: THREE.WebGLRenderer; sound: Pick<Sound, 'impact' | 'sparks'> }) {
  const map = new Float32Array(MAP_W * MAP_H * 4), // 行 = 遠さ, 列 = 画面の横の場所。R = 盛り上がり, G = 波, B = 描いた粒にゆずる所, A = 素早く回したときの波頭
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
  // 地図の行ごとの、遠さ・奥行き・1 マスの幅
  const rowsOf = (count: number) => {
    const q = Float32Array.from({ length: count }, (_, j) => distanceOf((j + 0.5) / count));
    return { q, z: q.map((n) => (n - 1) * PLANE), at: (z: number) => rowOf(clamp(1 + z / PLANE, 0.4, 12)) * count - 0.5 };
  };
  const mapRows = rowsOf(MAP_H),
    turnRows = rowsOf(TURN_H);
  const trail = new Float32Array(TRAIL_W * TRAIL_H * 4), // 描いた線が落とす光(色 × 強さ, A = 強さ)
    trailHalf = new Uint16Array(trail.length),
    trailTex = new THREE.DataTexture(trailHalf, TRAIL_W, TRAIL_H, THREE.RGBAFormat, THREE.HalfFloatType);
  const cut = new Float32Array(CUT_W * CUT_H), // 溝の深さ(0〜1)
    cutAge = new Float32Array(cut.length), // 彫られてからの秒数
    cutByte = new Uint8Array(cut.length),
    cutTex = new THREE.DataTexture(cutByte, CUT_W, CUT_H, THREE.RedFormat, THREE.UnsignedByteType);
  for (const tex of [trailTex, cutTex]) {
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
  }
  let trailing = -1; // まだ光や溝が残っている秒数
  const uniforms = { uDents: { value: Array.from({ length: DENTS }, () => new THREE.Vector4()) }, uDentTones: { value: Array.from({ length: DENTS }, () => new THREE.Color()) }, uDentN: { value: 0 }, uEye: { value: new THREE.Vector2() }, uFlip: { value: 0 }, uPeaks: { value: peaksTex }, uLand: { value: landRT.texture }, uSeeds: { value: seeds }, uMap: { value: mapTex }, uW: { value: worldW }, uPx: { value: 200 }, uTint: { value: tintTex }, uTrail: { value: trailTex }, uCut: { value: cutTex }, uTurn: { value: turnMap.tex }, uUpright: { value: uprightMap.tex } };

  // 粒: 手前から地平線まで、1 行おきに半分ずらして敷きつめる。ほんの少しだけばらす
  const spots = gridOf(ROWS, COLUMN, distanceOf),
    count = spots.length / 3,
    pos = new Float32Array(count * 3),
    seed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const [x, q, light] = [spots[i * 3], spots[i * 3 + 1], spots[i * 3 + 2]];
    pos[i * 3] = x + (Math.random() - 0.5) * 0.3 * COLUMN * q;
    pos[i * 3 + 1] = q * (1 + (Math.random() - 0.5) * 0.0015);
    for (let j = 0; j < 3; j++) seed[i * 4 + j] = Math.random();
    seed[i * 4 + 3] = light;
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
    ny = 240,
    grid = new Float32Array((nx + 1) * (ny + 1) * 3),
    index: number[] = [];
  for (let y = 0, i = 0; y <= ny; y++)
    for (let x = 0; x <= nx; x++, i++) {
      grid[i * 3 + 1] = distanceOf(y / ny);
      grid[i * 3] = ((x / nx) * 2 - 1) * 0.56 * grid[i * 3 + 1];
      if (x < nx && y < ny) index.push(i, i + 1, i + nx + 1, i + 1, i + nx + 2, i + nx + 1);
    }
  const hideGeo = new THREE.BufferGeometry();
  hideGeo.setAttribute('position', new THREE.BufferAttribute(grid, 3));
  hideGeo.setIndex(index);
  const hide = new THREE.Mesh(hideGeo, new THREE.ShaderMaterial({ uniforms, vertexShader: HIDE_VERT, fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }', colorWrite: false, side: THREE.DoubleSide }));
  points.frustumCulled = hide.frustumCulled = false;
  const group = new THREE.Group();
  group.name = 'shake';
  const spray = createSpray({ uniforms, runs: [RUN, CREST_RUN] });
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

  // 山の中心(画面の場所)。1 人なら画面の真ん中、増えたら、ほかの人から遠い所を選ぶ。遠さは、大勢でもあまり変えない(見える大きさをそろえる)
  function freeSpot(taken: Spot[]): Spot {
    if (!taken.length) return { x: 0, y: footAt(1.5) };
    const many = clamp01(taken.length / 12);
    let best = { x: 0, y: 0, near: -1 };
    for (let i = 0; i < 40; i++) {
      const x = (Math.random() - 0.5) * worldW * mix(0.6, 0.94, many),
        y = footAt(mix(mix(1.4, 1.1, many), mix(2, 2.7, many), Math.random()));
      let near = 8;
      for (const p of taken) near = Math.min(near, Math.hypot(p.x - x, (p.y - y) * 1.8));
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
        at: { x: spot.x, far: 0 },
        site: siteOf(spot.x, 1),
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
        tilt: { roll: 0, pitch: 0, twist: 0, away: 0 },
        angle: { roll: 0, pitch: 0, twist: 0, away: 0 },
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
      trail.list.unshift({ gain: big ? 1 : BETWEEN * Math.max(0, 1 - 3 * P.crowd), end: Infinity, at: turned / STEP - (trail.list.length ? 0 : JOIN), c: P.site, pan: P.at.x / (worldW / 2), rough: ROUGH * vary(), tongue: TONGUE * vary(), fine: vary(), jets: big ? makeJets() : null, struck: false, dir: 0, peak: 0, strong: 0, twist: 0, x: Math.random() * GRAIN, y: Math.random() * GRAIN }); // 新しい順。場所(cx, cy)は、生まれたときのまま動かない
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
      if (!recoil) sound.impact(strong * (big ? 1 : 0.5), big && strong > GENTLE[0] + 0.1, now.pan);
    }
    for (const w of trail.list) if (w.jets) throwGrains(P, w, dt, run, trail === P.crests ? 1 : 0);
  }
  // 中心 c から、向き a へ r だけ離れた所。画面から見えない所なら null
  function around1(c: Site, a: number, r: number) {
    const x = c.x + Math.cos(a) * r * c.k,
      z = c.z + Math.sin(a) * r * c.k,
      q = 1 + z / PLANE;
    return q < 0.6 || q > 6 || Math.abs(x / q) > worldW * 0.6 ? null : { x, z, h: heightNear(x, q) };
  }
  // 盛り上がる山のふもとから、外へ粒が飛び出す。山の上には出さない。高く速く盛り上がるほど多い
  function pushGrains(P: Person, M: Mound, grown: number) {
    const { crowd } = P;
    const thrown = spray.pour(grown * (1 - 0.97 * crowd), {
      front: (a) => around1(M.at, a, M.R * (1 + 0.55 * Math.random())),
      power: P.power,
      scale: runSmall(P) * M.at.k,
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
      const g = grain[grainAt(w, Math.cos(a) * r, Math.sin(a) * r, r, mix(1, 0.3, crowd))];
      return around1(w.c, a, r / (1 + w.rough * g)); // 乱れた先端の、本当の場所
    };
    let thrown = 0;
    for (const J of w.jets)
      if (since >= J.from && since < J.from + J.time) thrown += spray.emit(J, { front, a: w.dir + J.turn * (Math.abs(w.twist) > 0.6 * w.peak ? 2.6 : 1), power: w.peak, twist: w.twist, amount: w.strong * (1 - 0.97 * crowd), dt, kind, since, scale: runSmall(P) * w.c.k, tone: P.tone }); // ひねりは、全方向へ
    sound.sparks(thrown);
  }
  // 大地の場所 (x, 遠さ q) の、だいたいの盛り上がり(シェーダーの heightAt を簡単にしたもの)
  function heightNear(x: number, q: number) {
    const i = clamp(Math.floor((x / (q * worldW * 1.1) + 0.5) * MAP_W), 0, MAP_W - 1),
      j = clamp(Math.floor(rowOf(q) * MAP_H), 0, MAP_H - 1),
      o = (j * MAP_W + i) * 4,
      up = 1.9 * (1 - Math.exp(-map[o] / 1.9));
    return scaleAt(q) * (HEIGHT * up * (0.4 + 0.35 * up * up) + 0.8 * map[o + 1] + 2.6 * (1 - Math.exp(-map[o + 3] / 2.6)));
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
  function passing(w: Wave, x: number, y: number, r: number, now: number, delay: Float64Array, perRing: number, rings: number, small: number, echo: number, soft: number) {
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
    const hot = HOT * soft * (1 + WIDEN * delay[ringAt] * STEP); // soft = 遠くでは、地図のマスより細くならないように、太くする
    let high = since > hot ? Math.exp((hot - since) / (COOL * soft)) : 1;
    if (echo > 0 && w.gain === 1 && since > hot) {
      const k = Math.cos(((since - hot * 0.5) * STEP * Math.PI * 2) / ECHO_EVERY);
      if (k > 0) high = Math.max(high, echo * k * k * Math.max(0, 1 - (since * STEP) / ECHO_LAST));
    }
    hit[1] = w.gain * w.strong * Math.min(1, since / (JOIN * soft * soft)) * Math.min(1, left / JOIN) * high * Math.max(0.04, 1 + w.tongue * grain[o + 1] * Math.min(1, r / small));
    return true;
  }

  // 新しい山を立てる。中心から少しずらすので、振るたびに違う所が盛り上がる
  function raise(P: Person, d: { x: number; y: number }) {
    const wild = Math.random() * Math.PI * 2;
    P.mounds.push({ land: pickLand(P), rise: 0, tall: 0, was: 0, R: 1, at: P.site, long: 0, axis: 0, twist: 0, lean: P.lean, dx: d.x * SCATTER[0] + Math.cos(wild) * SCATTER[1], dy: d.y * SCATTER[0] + Math.sin(wild) * SCATTER[1] });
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
    const q = clamp(1 + (P.site.z + now.dy * wide * P.site.k) / PLANE, PLACES[0], PLACES[1]);
    const inner = 1 - 0.8 * (P.at.x / (worldW * MOVE_MOST)) ** 2; // 画面の端では、左右にはずらさない(山が端から離れないように)
    now.at = siteOf(clamp((P.site.x + now.dx * inner * wide * P.site.k) / q, -worldW * 0.48, worldW * 0.48), q);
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
    P.lean.y = -P.angle.pitch * (P.angle.pitch > 0 ? LEAN_AWAY : 1);
    const fresh = ease(dt, 0.12) * Math.min(1, s * 2);
    P.along[0] += (x * x - y * y - P.along[0]) * fresh;
    P.along[1] += (2 * x * y - P.along[1]) * fresh;
    const wantCrowd = 1 - Math.exp(-Math.max(0, moving - 1) / CROWD);
    P.crowd = P.fresh ? wantCrowd : P.crowd + (wantCrowd - P.crowd) * ease(dt, 0.8);
    // 角度 → 盛り上がる場所。前後は、いつでも手前の端から奥の端まで。左右は、1 人なら端から端まで。大勢のときは、自分の場所を中心に、画面の半分より広く
    const range = mix(1, MOVE_CROWD, P.crowd),
      to = {
        x: clamp(P.home.x + (P.angle.roll * MOVE + P.angle.roll ** 3 * MOVE_EDGE) * range * worldW, -worldW * MOVE_MOST, worldW * MOVE_MOST),
        // 1 / 遠さ が、画面での高さ。描く線と同じく、角度に合わせて、画面の下から上まで同じ割合で動く
        far: clamp(-Math.log(mix(1 / PLACES[0], 1 / PLACES[1], (P.angle.away + 1) / 2)) + clamp(Math.log(distanceAt(P.home.y, 0.9, 4) / 1.7), -1, 1) * APART * P.crowd, Math.log(PLACES[0]), Math.log(PLACES[1])),
      };
    if (P.fresh) P.at = { ...to };
    P.fresh = false;
    const go = ease(dt, FOLLOW),
      dx = (to.x - P.at.x) * go,
      dfar = (to.far - P.at.far) * go;
    P.at.x += dx;
    P.at.far += dfar;
    P.site = siteOf(P.at.x, Math.exp(P.at.far));
    P.slide += (Math.hypot(dx, dfar * 3.5) / dt - P.slide) * ease(dt, 0.03);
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
  const SOFTEST = 6; // 遠くの波を、いちばん太くする倍率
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
    const { x: cx, z: cz, k: big } = P.site,
      y0 = Math.max(0, Math.ceil(turnRows.at(cz - wide * big))), y1 = Math.min(TURN_H - 1, Math.floor(turnRows.at(cz + wide * big)));
    const at = (o: number, i: number, k: number) => wheel[o + i] + (wheel[o + 10 + i] - wheel[o + i]) * k;
    for (let j = y0; j <= y1; j++) {
      const y = (turnRows.z[j] - cz) / big, dx = (worldW * 1.1 * turnRows.q[j]) / TURN_W, left = dx * TURN_W * 0.5,
        x0 = Math.max(0, Math.ceil((cx - wide * big + left) / dx - 0.5)), x1 = Math.min(TURN_W - 1, Math.floor((cx + wide * big + left) / dx - 0.5));
      for (let i = x0; i <= x1; i++) {
        const x = ((i + 0.5) * dx - left - cx) / big, r = (Math.sqrt(x * x + y * y) / wide) * TURN_RINGS;
        if (r >= TURN_RINGS) continue;
        const w = (r | 0) * 10, k = r - (r | 0), o = (j * TURN_W + i) * 4, lit = at(w, 9, k);
        turnMap.now[o] += ((at(w, 0, k) - 1) * x + at(w, 1, k) * y) * big;
        turnMap.now[o + 1] += (at(w, 3, k) * x + (at(w, 4, k) - 1) * y) * big;
        turnMap.now[o + 2] += (at(w, 6, k) * x + at(w, 7, k) * y) * big;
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
    if (!P.waves.list.length && !P.crests.list.length) return;
    const corner = distance((STEPS - 4) * STEP, RUN) + START_R; // 記録が残っている間に、波が届くいちばん遠い所
    const far = Math.min(limit, corner * (1 + ROUGH)),
      crests = P.spun < travel(far, crestArrival, runSmall(P)) * STEP + 0.3; // 波頭が残っている間だけ計算する
    const rings = Math.min(RINGS, Math.ceil(far / 0.04)); // 地図のマスより細かければ足りる
    fillRings(P, far, limit, reach, small, crests, rings);
    const now = P.clock / STEP,
      rough = mix(1, 0.3, P.crowd),
      perRing = rings / far,
      gone = SOFTEST * (HOT * (1 + WIDEN * Math.min(waveDelay[rings], STEPS) * STEP) + COOL * 3.5), // 先端が通って、平らに戻るまで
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
          { x: cx, z: cz, k: big } = w.c,
          y0 = Math.max(0, Math.ceil(mapRows.at(cz - to * big))),
          y1 = Math.min(MAP_H - 1, Math.floor(mapRows.at(cz + to * big)));
        for (let j = y0; j <= y1; j++) {
          const y = (mapRows.z[j] - cz) / big,
            dx = (worldW * 1.1 * mapRows.q[j]) / MAP_W,
            left = dx * MAP_W * 0.5,
            soft = clamp(Math.max(dx, (mapRows.z[Math.min(MAP_H - 1, j + 1)] - mapRows.z[Math.max(0, j - 1)]) / 2) / big / 0.27, 1, SOFTEST) * (1 + Math.max(0, big - 1) * smooth(clamp01((1.4 - mapRows.q[j]) / 0.5))), // 奥で生まれた大きな波が手前まで来たときは、先端をなだらかに(地図のマスの段が見えないように)
            wide = Math.sqrt(Math.max(0, to * to - y * y)),
            skip = from * from > y * y ? Math.sqrt(from * from - y * y) : 0, // 内側は、もう平ら
            x0 = Math.max(0, Math.ceil((cx - wide * big + left) / dx - 0.5)),
            x1 = Math.min(MAP_W - 1, Math.floor((cx + wide * big + left) / dx - 0.5)),
            jump = Math.floor((cx + skip * big + left) / dx - 0.5);
          for (let i = x0; i <= x1; i++) {
            const x = ((i + 0.5) * dx - left - cx) / big;
            if (skip && x > -skip && x < skip && i < jump) {
              i = jump - 1;
              continue;
            }
            const r = Math.sqrt(x * x + y * y);
            if (!passing(w, x, y, r, now, delay, perRing, rings, rough, trace, soft)) continue;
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
  // 地図のうち、at から横 wide・奥行き high までのマスを順に見る(x, y = at からの距離)
  function around(at: Site, wide: number, high: number, visit: (x: number, y: number, o: number) => void) {
    const y0 = Math.max(0, Math.floor(mapRows.at(at.z - high * at.k))),
      y1 = Math.min(MAP_H - 1, Math.ceil(mapRows.at(at.z + high * at.k)));
    for (let j = y0; j <= y1; j++) {
      const y = (mapRows.z[j] - at.z) / at.k,
        dx = (worldW * 1.1 * mapRows.q[j]) / MAP_W,
        left = dx * MAP_W * 0.5,
        x0 = Math.max(0, Math.floor((at.x - wide * at.k + left) / dx)),
        x1 = Math.min(MAP_W - 1, Math.ceil((at.x + wide * at.k + left) / dx));
      for (let i = x0; i <= x1; i++) visit(((i + 0.5) * dx - left - at.x) / at.k, y, (j * MAP_W + i) * 4);
    }
  }
  const HILL = Float32Array.from({ length: 1001 }, (_, i) => Math.exp((-i / 200) * 1.1)); // 山のすそ野の形
  // cos と sin の表(0〜20 ラジアン)。場所ごとに計算すると重い
  const COS = Float32Array.from({ length: 2001 }, (_, i) => Math.cos(i / 100)),
    SIN = Float32Array.from({ length: 2001 }, (_, i) => Math.sin(i / 100));
  function stampMound({ at, R, tall, long, axis, twist, land, lean }: Mound, { r, g, b }: THREE.Color) {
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
    around(at, wide, deep, (x, y, o) => {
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
      dx = (worldW * 1.1) / MAP_W, // 画面での 1 マスの幅は、どの行でも同じ
      far = HUSH * 1.9,
      soon = ease(dt, 0.08);
    for (let i = 0; i < hush.length; i++) hush[i] *= keep;
    for (const { pos } of heads) {
      const cx = (pos.x + worldW * 0.55) / dx;
      for (let j = 0; j < MAP_H; j++) {
        const high = footAt(mapRows.q[j]) - pos.y; // 画面で、線のうしろに見える所
        if (Math.abs(high) > far) continue;
        for (let i = Math.max(0, Math.floor(cx - far / dx)); i <= Math.min(MAP_W - 1, cx + far / dx); i++) {
          const x = ((i + 0.5 - cx) * dx) / HUSH,
            y = high / HUSH,
            o = j * MAP_W + i,
            seedAt = ((j & (GRAIN - 1)) * GRAIN + (i & (GRAIN - 1))) * 2,
            to = Math.exp(-(x * x + y * y) * (1 + HUSH_ROUGH * grain[seedAt]));
          if (to > hush[o]) hush[o] += (to - hush[o]) * soon;
        }
      }
    }
  }

  // 線の 1 コマ分(from → to)のまわりの、地図のマスごとに呼ぶ。k = 線からの近さ(1 → 0)
  function along({ from, to }: Mark, wide: number, W: number, H: number, put: (o: number, k: number) => void) {
    const dx = worldW / W, dy = (WORLD_H / 2 - FLOOR_Y) / H, r = Math.max(wide, dx, dy), far = r * 2,
      lx = to.x - from.x, ly = to.y - from.y, long = lx * lx + ly * ly || 1,
      col = (x: number) => (x + worldW / 2) / dx - 0.5, row = (y: number) => (y - FLOOR_Y) / dy - 0.5;
    const i1 = Math.min(W - 1, col(Math.max(from.x, to.x) + far)), j1 = Math.min(H - 1, row(Math.max(from.y, to.y) + far));
    const i0 = Math.max(0, Math.ceil(col(Math.min(from.x, to.x) - far))), edge = 1 / (far * far);
    for (let j = Math.max(0, Math.ceil(row(Math.min(from.y, to.y) - far))); j <= j1; j++) {
      const y = (j + 0.5) * dy + FLOOR_Y - from.y;
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * dx - worldW / 2 - from.x, dot = (x * lx + y * ly) / long,
          n = dot < 0 ? 0 : dot > 1 ? 1 : dot, ax = x - lx * n, ay = y - ly * n,
          k = 1 - (ax * ax + ay * ay) * edge; // k⁴ は、釣り鐘の形(exp)とほぼ同じで、ずっと軽い
        if (k > 0) put(j * W + i, k * k * k * k);
      }
    }
  }
  const openAt = (age: number) => (age < CUT_LIFE[0] ? 1 : 1 - smooth(clamp01((age - CUT_LIFE[0]) / (CUT_LIFE[1] - CUT_LIFE[0])))); // 溝が、まだどれだけ開いているか
  // 描いている線の真下を、その人の色で照らし、線の形の溝を彫る
  function carve(marks: Mark[], dt: number) {
    if (marks.length) trailing = CUT_LIFE[1] + 0.1;
    else if (trailing < 0) return;
    trailing -= dt;
    const keep = trailing > 0 ? Math.exp(-dt / TRAIL_LIFE) : 0;
    for (let i = 0; i < trail.length; i++) trail[i] *= keep;
    for (let i = 0; i < cut.length; i++) if (cut[i] !== 0 && (cutAge[i] += dt) > CUT_LIFE[1]) cut[i] = 0;
    for (const m of marks) {
      along(m, TRAIL * Math.min(1, 0.35 + 0.65 * sizeAt(m.to.y)), TRAIL_W, TRAIL_H, (o, k) => {
        if (k <= trail[o * 4 + 3]) return;
        trail[o * 4] = m.color.r * k;
        trail[o * 4 + 1] = m.color.g * k;
        trail[o * 4 + 2] = m.color.b * k;
        trail[o * 4 + 3] = k;
      });
      if (m.wide > 0) along(m, CUT_WIDE * Math.sqrt(m.wide), CUT_W, CUT_H, (o, k) => {
        if (k < cut[o] * openAt(cutAge[o])) return;
        cut[o] = k;
        cutAge[o] = 0;
      });
    }
    for (let i = 0; i < trail.length; i++) trailHalf[i] = trail[i] > 0.0005 ? THREE.DataUtils.toHalfFloat(trail[i]) : 0;
    for (let i = 0; i < cut.length; i++) cutByte[i] = cut[i] === 0 ? 0 : 255 * cut[i] * openAt(cutAge[i]);
    trailTex.needsUpdate = cutTex.needsUpdate = true;
  }

  function update(dt: number, { pixelsPerUnit = 200, heads = [], marks = [], t = 0 }: { pixelsPerUnit?: number; heads?: { pos: Spot }[]; marks?: Mark[]; t?: number } = {}) {
    uniforms.uEye.value.set(DRIFT[0] * Math.sin(t * 0.13), DRIFT[1] * Math.sin(t * 0.17 + 1)); // 目が、ゆっくり動く
    uniforms.uPx.value = pixelsPerUnit;
    let moving = 0;
    for (const P of people.values()) if (!P.gone && P.still < HOLD) moving++;
    if (heads.length || hushed > 0) {
      yieldTo(heads, dt);
      dirty = true;
    }
    carve(marks, dt);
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
  const flip = (on: boolean) => void (uniforms.uFlip.value = on ? 1 : 0); // 水に映る姿を描く間
  return { group, uniforms, flip, hear, leave, update, resize, clear, motion, count: () => people.size, grains: () => spray.count() };
}
