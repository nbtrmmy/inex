import * as THREE from 'three';
import type { Draw } from '../../shared/protocol.ts';
import type { Dust } from './dust.ts';
import type { Floor } from './floor.ts';
import { createHead, crowdHeads, type Head } from './head.ts';
import { options } from './options.ts';
import type { Smoke, SmokeOwner } from './smoke.ts';
import type { Head as Drawing, Sound } from './sound.ts';
import type { Stage } from './stage.ts';
import { LIME, glowOf, toneOf } from './tones.ts';
import { DEEP_AT, DEPTH_OF, DRAW_Z, EDGE, FLOOR_Y, GRAIN_AT, belowAt, mirrorAt, WORLD_H, calmAt, WOBBLE, clamp01, deepAt, lightAt, sizeAt, smooth, wobbleAt } from './world.ts';

// 描く: 指の動きを、重さのある光の頭が追いかけて、線・尾・煙・塵を残す
//   1. 頭    : 指先の粒の集まり(head.ts)。その人の色
//   2. 尾    : 頭のすぐ後ろが太く明るく、遠いほど細く暗い。速いほど長い。離すと縮む
//   3. 線    : 通った道が焼き付いたように光り、冷めて、粒にほどけて消える
//   4. 塵    : 頭からこぼれ、線から吹き出し、風に流されて消える(dust.ts)
//   奥行き   : 触った高さで決まる。水の上では、上ほど奥(地面から少し浮いて、遠ざかる)。水面から下は、真下へ潜る。画面での場所は、触った場所のまま(world.ts の lineAt)
//   水の中   : スマホの下の方は、水の中。水面を越えると、谷としぶき。水の中では、ゆらゆら揺れて見え、深いほど暗く、泡が昇る
//   離すと   : その場に残り、粒にほどける。地面には触れていないので、形は残さず、光だけを真下に落とす(shake-field.ts の shine)
//   5. 煙    : 通った道に湧いて、渦に乗って広がり、消える(smoke.ts)

const PR = options.pr;
const WHITE = new THREE.Color(0xf2f2f2);
const AVOID_R = 0.675; // 頭の半径(光の玉より大きく、まわりの煙を押しのける範囲)
const FLOOR_REST_Y = -2.072; // 落ちる玉の底が、水面に着く高さ
// 真横から見た世界: スマホの縦はそのまま「高さ」。スマホの端が、画面の端。上 = 空の高い所、下 = 水の中
const TOP_Y = (WORLD_H / 2) * EDGE; // スマホの一番上が着く高さ
const REACH_Y = -TOP_Y; // スマホの一番下が着く高さ
const SIDE = 0.1; // 広げると、大きく描いた円が、ひし形にゆがむ。 スマホの左右の端から、この幅(画面の幅に対する割合)に入ると、線がぐっと伸びて、画面の端まで届く
const SIDE_END = 0.985; // ここまで触れたら、もう画面の端(指の中心は、ガラスのふちまでは行けない)
// 水面を、指で越える
const CROSS = 0.08; // 水面からこれだけ離れたら、越えたことにする(水面の上をなぞっても、何度も跳ねない)
const CROSS_GAP = 220; // 続けて跳ねない時間(ms)
const CROSS_FAST = 26; // この速さで越えたとき、いちばん強く跳ねる
const CROSS_IN = [0.24, 1] as const, // 入るときの強さ [そっと, 速く]。1 = 上から落ちたとき
  CROSS_OUT = [0.12, 0.5] as const; // 出るとき
const WET_THICK = 1.15; // 水の中の線の、いちばん太い所(太いと、平たい帯に見える)
const BUBBLES = [130, 85] as const; // 水の中の線から出る泡 [1 秒に, 1 進むごとに]
// 大勢が描いているとき。重なって真っ白につぶれないように、全員を同じだけ控えめにする [いちばん混んだときの、1 人のときに対する割合]
const CROWD = 9; // 何人くらいから控えめになるか(大きいほどゆっくり)
const CROWD_THICK = 0.36; // 筆のいちばん太い所
const CROWD_LIGHT = 0.3; // 線・頭・尾の明るさ
const CROWD_SMOKE = 0.25; // 煙と、線から吹き出す粒の量
const CROWD_HAZE = 0.1; // 煙の明るさ(いちばん重なって、いちばん白くつぶれるので、強めに抑える)
const CATCH_UP = 6; // 遅れてまとめて届いた点を、最大で何倍の速さでたどるか(形は変えずに、早送りで追いつく)

// 慣性: 頭は指にバネでつながっている。重さがあるので、急に曲がると少し外へふくらみ、止めると少し行き過ぎて戻る
const SPRING_W = 28; // バネの強さ(大きいほど指にぴったり。小さいほど重くゆったり)
const SPRING_DAMP = 0.85; // 減衰(1 で行き過ぎなし。小さいほどびよんと揺れる)
// 指を離したあと: 離した位置の少し先まで勢いで流れて、すっと止まる
const GLIDE_REACH = 0.01; // 離した瞬間の速さ × この秒数ぶん先まで流れる(大きいほど遠く)
const GLIDE_STOP = 0.15; // この速さまで落ちたら終わり
const GLIDE_MAX = 900; // 最長で流れる時間(ms)
const FAST = 31; // この速さ(ワールド単位/秒)以上を「速い」とする。スマホの横いっぱい(約 4.5)を 0.15 秒で払うくらい
const MAX_STROKE_POINTS = 4000,
  MAX_STROKES = 150; // 50人が同時に描いても、すぐには消えない数
const HEAD_R = 0.32; // 彗星の頭(光の塊)の大きさ。指で触っている部分なので大きく見せる
const TAIL_W = HEAD_R * 1.5; // 尾の付け根の太さ(半分の幅)。頭の光の円(= 煙があける穴)と同じにして、境目を出さない
const TAIL_STEP = 0.06; // 尾の光の玉を置く間隔(小さいほどなめらか)
const TAIL_GAIN = 1.2; // 尾の明るさ
const TAIL_MIN = 3,
  TAIL_MAX = 7; // 尾の長さ(ワールド単位)。ゆっくり → 短い、速い → 長い
const TAIL_TINT = 0.6; // 尾にその人の色をどれだけ混ぜるか(0 = 白, 1 = その人の色)
// 刻まれた光の線(engrave): 通った道が、焼き付いたように光り、冷めて細い刻線として残り、ゆっくり消える。?engrave=0 で無し
const ENGRAVE_LIFE = 1.7; // 消えきるまでの秒数。長いと、振りや声の表現が見えにくくなる
const ENGRAVE_FADE_START = ENGRAVE_LIFE * 0.76; // ここまではしっかり光り続け、ここから粒にほどけて「フワン」と消える
const BEHIND = 0.45; // 手前の山のうしろに入った線の、透けて見える明るさ(0 = 隠れる)
const NEARER = 0.88; // 線を、実際の遠さより、どれだけ手前とみなすか(平らな岩の起伏では隠れず、山にだけ隠れるように)
const ENGRAVE_HOT = 0.5; // 通った直後だけ足される、短い強い光
const ENGRAVE_HOT_T = 0.5; // その光が冷めていく時間(秒)
const ENGRAVE_REST = 0.62; // 刻まれたあと、落ち着いた線の明るさ(描いた瞬間 = 1)。ほかの表現に場所をゆずる
const ENGRAVE_CORE = 2.3; // 白い芯の明るさ(高さの明るさ倍率が掛かって、1 をわずかに超える所だけブルームで光る)
const ENGRAVE_W = 0.03; // 芯の太さ(半分の幅。高さの大きさ倍率が掛かる)
const ENGRAVE_GLOW = 0.18; // まわりの光(ハロー)の太さ(半分の幅)
const ENGRAVE_TO_DUST = 4; // 消え始めた線の点 1 つから、煙の粒を何個湧かせるか(線が粒にほどけて、そのまま漂う)
const LINE_CAP = 0.6; // ゆっくり離したときの「止め」: 抜きをこの距離でまるくすぼめる
// 筆のような太さ: ゆっくり動かすと太く(墨をたっぷり含んだ筆)、速いと細く(かすれた払い)、止まって溜めるとさらに太る
const BRUSH_THICK = 3.8,
  BRUSH_THIN = 1.0; // いちばん細い所は、ライトセーバーのような一定の太さ(1 = 基本の太さ)。筆らしさは、太い方を太くして出す // ゆっくり / 速いときの太さの倍率
const BRUSH_OPEN = 0.58; // 1 進むごとに、どれだけ太くなれるか
const BRUSH_DWELL = 0.7; // 止まって溜めたときに足される太さ
const BRUSH_FOLLOW = 5; // 太くなる速さ(小さいほど、筆圧がゆっくり戻る)
const BRUSH_FLICK = 18; // 細くなる速さ(大きいほど、はじく瞬間に一気に細くなる)
const BRUSH_ACC = 155; // この加速(ワールド単位/秒²)で、はじく動きとして最大に効く
const BRUSH_ACC_THIN = 0.3; // はじく(加速する)ほど、さらに細くなる割合
const BRUSH_IN = 0.2; // 入り: 細い線でも、この距離をかけて丸く始まる
const HARAI_LEN = 3.2; // 速く離したときの「払い」: 抜きを、この距離だけ長く、鋭くすぼめる
// 上下の世界(床は floor.js の FLOOR_Y)。下へ放ると落ちて飛び散り、上へ放つとフワッとほどける
const GRAVITY = 28; // 落ちる加速(ワールド単位/秒²)
const FLING = 11; // 離す瞬間の縦の速さがこれ以上で、放ったことにする(下 = 落下, 上 = 浮上)
const FLING_LEN = 1.9; // 放ったとみなすのは、終わりのこの長さが、まっすぐなときだけ(円や字の終わりの勢いでは、飛んでいかない)
const FLING_STRAIGHT = 0.975; // まっすぐさ(両端の距離 ÷ 道のり)
const RISE_BUOY = 3; // 浮上中の浮力
const RISE_V_MAX = 15; // 浮上の初速の上限(画面の外まで飛ばない)
const RISE_TIME = 1.8; // 浮上してほどけきるまでの秒数
const SPLASH_N = 1800; // 床に落ちたときの、しぶきの粒の数(最大)。硬い火花ではなく、煙へ溶けていく粒
const SPLASH_SMOKE = 320; // 床を這う煙の粒の数(最大)
const SPLASH_CROWN = 620; // 冠のように外へ・上へ飛んで、渦に乗って流れる煙の粒の数(最大)
const SPLASH_PLUME = 520; // 少し遅れて、ふんわり立ちのぼる煙の粒の数(最大)
const PLUME_DELAY = 0.18,
  PLUME_TIME = 0.9; // 煙が立ちのぼり始めるまで / 立ちのぼり続ける秒数
const SPLAT_TIME = 0.55; // 玉がつぶれて、粒にほどけきるまでの秒数
// 水面を突き抜ける: 落ちた線は、そのまま水の中へ伸びて、水の抵抗ですぐ遅くなる
const WATER_DRAG = 7; // 水中の抵抗(1/秒)
const SINK_TIME = 0.9; // 水中を進み続ける最長の秒数
const SINK_MAX = 2.6; // 水面からこの深さまで進んだら終わり
const SINK_STOP = 1.2; // この速さまで落ちたら終わり
// 軌跡の幅: 速いほど細い軌跡、長く止まるほど大きな丸が残る(筆の太さと同じ向き)
const TRAIL_FAST_K = 0.4; // いちばん速いときの、軌跡の輪の半径の倍率
const TRAIL_DWELL_K = 1.55; // 長く止まったときの、輪の半径の倍率
const BALL_DWELL_K = 1.25; // 長く止まったとき、玉そのものがふくらむ倍率
const TRAIL_SHRINK = 12; // 細くなる速さ(はじく瞬間に一気に)
const TRAIL_GROW = 2.2; // 大きくなる速さ(ゆっくりふくらむ)
// 速い draw のエフェクト: 玉のふちから後ろへ流れる航跡、まわりの煙を左右へ割る波、はじいた瞬間の円錐状の衝撃
const WAKE_MIN = 6; // この速さ(ワールド単位/秒)から航跡が出始める
const WAKE_RATE = 1100; // 最高速のとき、1 秒あたりに出す粒の数
const WAKE_GRAV = 0.02; // 航跡の粒の重力(ほぼ 0。遅くなったら渦の流れに乗り移る道を使うための値)
// 線から吹き出す粒: 描いている間ずっと、刻まれたばかりの線の両側から、その人の色の粒が、進む向きと逆へ流れ出る
const RIM_RATE = [1300, 7000] as const; // 1 秒あたりの粒の数 [ゆっくり, 速い]
const RIM_FULL = 19; // この速さ(ワールド単位/秒)で、いちばん多くなる
const RIM_BACK = 0.55; // 吹き出すのは、線が刻まれてから、この秒数の間
const RIM_OUT = [0.7, 7.5] as const; // 線から離れていく速さ [ふつうの粒, いちばん遠くへ飛ぶ粒]
const RIM_TONE = 0.8; // その人の色になる粒の割合
const PUSH_MIN = 9; // この速さから、まわりの煙を左右へ割る
const PUSH_R = 2.6; // 煙を割る範囲(玉の半径に対する倍率)
const STRIKE_ACC = 0.45; // この加速(0..1)以上ではじいたとき、衝撃を出す
const STRIKE_MIN_SPEED = 11; // 衝撃が出る最低の速さ
const STRIKE_GAP = 320; // 衝撃の最短の間隔(ms)
const TURN_FULL = 14; // この速さ(ラジアン/秒)で曲がったら、音のうねりが最大
const FLICK_FROM = 0.22; // この速さ(FAST = 1)以上で離したら、放った音を鳴らす
const TOUCH = 0.35; // 指を置いた瞬間の音の強さ(はじいたとき = 1)
const STRIKE_N = 260; // 衝撃で出る粒の数(最大)
const DWELL_SPEED = 4.5; // この速さ(ワールド単位/秒)より遅ければ「止まっている」
const DWELL_RATE = 420; // 止まっている間、まわりに置く粒の数(1 秒あたり、最大)
const CLOUD_N = 1800; // 離したときに残す粒の数(長く止まったときの最大)
const SMOKE_PER_UNIT = 170; // 1 進むごとに湧く煙の粒の数(多いほど濃い煙)
const SMOKE_SPREAD = 0.54; // 煙が湧く幅(半分)。ゆっくり描くほど広い
const THIN_SPREAD = 0.16; // いちばん速いときの、煙が湧く幅(ふつうに対する倍率)
const BEAD_AMOUNT = 0.45; // 軌跡の太さ・濃さの、場所によるむら(ふくらみとくびれ)
const P_RATE = 52; // 頭からこぼれる塵の量(大きいほど多い)
const LOST = 30000; // これだけ点が届かなければ、離したものとみなす(ms)
const LIGHT_R = 2.4; // 頭が粒を照らす半径(頭の大きさに対する倍率)

const hash1 = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const vnoise = (x: number) => {
  const i = Math.floor(x),
    f = x - i,
    u = f * f * (3 - 2 * f);
  return hash1(i) * (1 - u) + hash1(i + 1) * u;
};

interface Point {
  x: number;
  y: number;
  b: number; // 明るさ
  bw: number; // 筆の太さ
  c: number; // 始まりからの距離
  t: number; // 置かれた時刻(秒)。刻線の光り方に使う
}

interface Stroke extends SmokeOwner {
  sourceId: string;
  color: THREE.Color;
  tone: number;
  hue: number;
  tint: THREE.Color; // 煙の色
  seed: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  tail: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  head: Head | null; // 消えたら null
  pos: THREE.Vector3;
  vel: THREE.Vector3; // 実際に動いた速さ
  mv: THREE.Vector3; // バネの速度
  target: THREE.Vector3;
  ahead: THREE.Vector3[]; // まだたどっていない点。1 フレームに 1 つずつ追いかける。たまったら、早送りで追いつく
  ending: boolean; // 指はもう離れたが、まだたどっていない点がある
  pts: Point[];
  lineFrom: number; // ここから先の線を作り直す
  dissIdx: number; // ここまでの点は、粒にほどけ始めている
  active: boolean;
  gliding: number; // 指を離して滑っている間は、離した時刻
  ended: number;
  mark: { x: number; y: number }; // 前のコマの場所(地面を照らすため)
  lastMsg: number; // 最後に点が届いた時刻(end が届かなかったときの見張り用)
  mode: null | 'fall' | 'splat' | 'rise'; // null = 指で操作 / 'fall' = 下へ放って落ちている / 'splat' = 床に当たった / 'rise' = 上へ放ってほどけている
  wet: boolean; // 水の中にいる
  sink: boolean; // 水面を突き抜けて、水の中を進んでいる
  plunge: boolean; // 床(水面)に当たって、突き抜けている途中(まだ線の中心は水面より上)
  riseT0: number;
  splatT0: number;
  sinkT0: number;
  press: number; // 床に押し付けられている度合い(0..1)
  lastHit: number;
  lastBurst: number;
  speed: number;
  heard: Drawing; // 音に伝えること
  way: number; // 前のコマの、進む向き(ラジアン)
  prevSp: number;
  size: number; // 奥行きによる大きさの倍率
  b: number; // いまの線の明るさ(速さで変わる)
  bw: number; // いまの筆の太さの倍率(速さ・溜めで変わる)
  tailLen: number;
  resAcc: number;
  swell: number; // 頭と尾の濃さ。離すと 0 へ
  endFast: number; // 離した瞬間の速さ(0..1)。速いほど鋭い「払い」で終わる
  endLen: number; // 抜きをすぼめる距離
  trailK: number; // 軌跡の輪の半径の倍率(速いと細く、止まると大きく)
  ballK: number; // 玉の大きさの倍率(止まると少しふくらむ)
  dwellK: number;
  dwell: number; // 止まっている秒数(長く止まるほど、玉の形が残る)
}

interface Plume {
  s: Stroke;
  x: number;
  w: number;
  from: number;
  until: number;
  n: number;
  done: number;
}

// 背景の流体へ渡す、一瞬の衝撃。hx, hy があれば空中(進む向き)、なければ床
interface Burst {
  x: number;
  y: number;
  hx?: number;
  hy?: number;
  tone: number;
  age: number;
  s: number;
}

// 背景の流体や大地に見せる、動いているもの
export interface Mover {
  pos: { x: number; y: number };
  vel: { x: number; y: number };
  tone: number;
  wet?: boolean; // 水の中にいる
}

interface Deps {
  stage: Stage;
  dotTex: THREE.Texture;
  smoke: Smoke;
  dust: Dust;
  floor: Floor;
  sound: Sound;
}

const strokeIndex = new Uint16Array(MAX_STROKE_POINTS * 6); // 点 i と i+1 の左右の頂点で四角形を作る。最後の点の先に、丸い先端の分がもう 1 つ付く
for (let i = 0; i < MAX_STROKE_POINTS; i++) {
  const a = i * 2;
  strokeIndex.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
}
const haloGeo = new THREE.PlaneGeometry(1, 1);
const strokeSide = new Float32Array((MAX_STROKE_POINTS + 1) * 2); // 帯の左右(+1 / -1)
for (let i = 0; i <= MAX_STROKE_POINTS; i++) {
  strokeSide[i * 2] = 1;
  strokeSide[i * 2 + 1] = -1;
}
// 刻線のシェーダー: 点が置かれてからの時間だけで光り方が決まるので、CPU は毎フレーム作り直さない
const ENGRAVE_VERT = /* glsl */ `
  attribute float aSide, aBorn, aB, aCap;
  uniform float uClock, uFlip;
  varying float vSide, vB, vAge, vY, vCap;
  varying vec2 vAt;
  ${DEPTH_OF}
  ${GRAIN_AT}
  ${WOBBLE}
  void main() {
    vSide = aSide;
    vCap = aCap;
    vB = aB * (1.0 - uFlip * smoothstep(0.9, 1.7, lineAt(position.y))); // 水に映る姿は、水から離れるほど薄い
    vY = position.y;
    vAge = uClock - aBorn;
    vec2 seen = wobble(position.xy, uClock);
    seen.y = mix(seen.y, mirrorAt(seen.y), uFlip);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(seen, position.z, 1.0);
    vAt = position.xy;
    gl_Position.z = depthOf(lineAt(position.y) * ${NEARER.toFixed(2)}) * gl_Position.w; // 手前の山のうしろに入る
  }
`;
// ライトセーバーのような断面: はっきりした白い芯 + なめらかな光のふち(その人の色が少し混ざる)。
// 終わりは、粒にほどけながら少しふくらんで消える
const ENGRAVE_FRAG = /* glsl */ `
  uniform vec3 uTint;
  uniform float uShare, uFlip, uClock, uCalm;
  varying vec2 vAt;
  ${DEEP_AT}
  varying float vSide, vB, vAge, vY, vCap;
  void main() {
    float heat = exp(-vAge / ${ENGRAVE_HOT_T.toFixed(2)});
    float kf = smoothstep(${ENGRAVE_FADE_START.toFixed(2)}, ${ENGRAVE_LIFE.toFixed(2)}, vAge);
    float d = length(vec2(vSide, vCap)); // 線の中心からの距離。先端では、先へも同じように薄れて、丸く閉じる
    float r = ${(ENGRAVE_W / ENGRAVE_GLOW).toFixed(3)};
    float halo = exp(-d * d * 6.0) * (1.0 - smoothstep(0.7, 1.0, d));
    vec3 col;
    // 消えるとき: ふちの光が先にやわらかく薄れ、芯は粒が抜けるように少しずつ穴が増え、明るさもなめらかに下がる
    float h = fract(sin(dot(floor(gl_FragCoord.xy * 0.5) + floor(vAge * 6.0), vec2(127.1, 311.7))) * 43758.5453);
    // 水面より下へ入る度合い(0..1)。境目はなめらかにつなぐ
    float dep = max(${FLOOR_Y.toFixed(3)} - vY, 0.0);
    float inW = smoothstep(0.0, 0.3, dep);
    float core = 1.0 - smoothstep(r * mix(0.75, 0.1, inW), r * mix(1.0, 1.25, inW), d); // 水の中では、芯のふちもにじむ
    // 水の上: 粒が抜けるように穴が増える(同時に煙の粒が湧く)。水の中: 穴は作らず、なめらかに薄れる(穴だけ残るとギザギザに見えるため)
    float keep = mix(step(h, 1.0 - kf), 1.0 - kf, inW);
    float swell = mix(1.0 + 0.5 * sin(kf * 3.14159), 1.0, inW); // ほどける瞬間、ふわっとふくらむ
    col = (vec3(core * (${ENGRAVE_CORE.toFixed(2)} + ${ENGRAVE_HOT.toFixed(2)} * heat) * (1.0 - 0.35 * inW)) * mix(vec3(1.0), uTint, 0.45 * inW) + uTint * halo * (0.28 + 0.4 * heat)) * keep * swell * mix(1.0, ${ENGRAVE_REST.toFixed(2)}, smoothstep(0.25, 1.2, vAge));
    // 水面より下: 水ごしに見える。線の形はそのままに、その人の色が少し混ざり、深いほど暗く、光の網のように明るさが揺れる
    float web = sin(vAt.x * 5.3 + vAt.y * 3.1 + uClock * 2.4) * sin(vAt.x * 2.7 - vAt.y * 6.7 - uClock * 1.7);
    col *= mix(1.0, 0.9 + 0.6 * web, inW) * deepAt(vY);
    col *= 1.0 - uFlip * smoothstep(0.0, 0.04, dep); // 水に映るのは、水の上だけ
    gl_FragColor = vec4(col * vB * uShare * uCalm, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createStrokes({ stage, dotTex, smoke, dust, floor, sound }: Deps) {
  const { scene } = stage;
  const uClock = { value: 0 },
    uFlip = { value: 0 }, // 1 = 水に映る姿を描いている
    uCalm = { value: 1 }; // 大勢のときの明るさ
  let crowd = 0; // 混みぐあい(0 = 1 人, 1 = 大勢)
  const strokes: Stroke[] = [];
  const active = new Map<string, Stroke>(); // 端末ごとの、描いている途中の線
  const plumes: Plume[] = []; // 遅れて立ちのぼる煙
  const bursts: Burst[] = [];
  const owners = new Map<string, number>(); // sourceId → 煙の持ち主の番号
  let total = 0;
  // 尾の描画で使う作業用の変数
  const m4 = new THREE.Matrix4(),
    q4 = new THREE.Quaternion(),
    sc = new THREE.Vector3(),
    ps = new THREE.Vector3(),
    tmpB = new THREE.Color();
  // 入力は 0..1 の座標。ワールド座標に変換する。縦は、スマホの上端〜下端が、そのまま高さになる。
  // 横は、触れた場所だけが画面の端から端へ対応し(左端に触れれば、画面の左端)、そこから先は、縦と同じ縮尺で動く。だから円は円のまま。
  // ただし、スマホの左右の端に近づいたときだけは、ぐっと伸びて、画面の端まで届く。
  // 前の線がまだ光っている間に描き足した線は、前の線と同じ基準で置く(目・鼻・口が、ばらばらの場所に離れない)
  const anchors = new Map<string, { x: number; from: number; until: number }>(); // x = 触れた場所(0..1), from = その、画面での場所, until = いつまで使うか
  function toWorld(sourceId: string, { x, y, ratio }: { x: number; y: number; ratio?: number }, begins: boolean) {
    const wide = stage.worldW * EDGE,
      now = performance.now(),
      high = TOP_Y + (REACH_Y - TOP_Y) * y;
    if (!ratio) return new THREE.Vector3((x - 0.5) * wide, high, 0); // 画面の中で試すとき(マウスの真下に出す)
    let anchor = anchors.get(sourceId);
    if (!anchor || (begins && now > anchor.until)) anchors.set(sourceId, (anchor = { x, from: (x - 0.5) * wide, until: 0 }));
    anchor.until = now + ENGRAVE_LIFE * 1000;
    const from = anchor,
      scale = Math.min(wide, ratio * (TOP_Y - REACH_Y)),
      way = x > from.x ? 1 : -1, // 触れた場所から、右か左か。左右は同じ計算なので、右として考える
      go = (x - from.x) * way, // 触れた場所からの距離
      room = (way > 0 ? 1 - from.x : from.x), // 端までの距離
      short = room * (wide - scale), // そのままの縮尺で端まで行ったとき、画面の端に足りない長さ
      start = Math.max(0, room - SIDE),
      end = Math.max(start + 1e-3, room - (1 - SIDE_END)),
      pull = clamp01((go - start) / (end - start)),
      reach = Math.min(room * wide, go * scale + short * pull ** 3);
    return new THREE.Vector3(from.from + way * reach, high, 0);
  }
  function ownerOf(sourceId: string) {
    if (!owners.has(sourceId)) owners.set(sourceId, owners.size + 1);
    return owners.get(sourceId)!;
  }

  const softTex = (() => {
    // 尾の光の玉。中心から外へなだらかに消える
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();

  function newStroke(p: THREE.Vector3, sourceId: string, hue?: number): Stroke {
    if (strokes.length >= MAX_STROKES) {
      // 多すぎたら一番古い線から消す
      const old = strokes.shift()!;
      if (active.get(old.sourceId) === old) active.delete(old.sourceId);
      removeStroke(old);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((MAX_STROKE_POINTS + 1) * 2 * 3), 3));
    geo.setAttribute('aSide', new THREE.BufferAttribute(strokeSide, 1));
    geo.setAttribute('aBorn', new THREE.BufferAttribute(new Float32Array((MAX_STROKE_POINTS + 1) * 2), 1));
    geo.setAttribute('aB', new THREE.BufferAttribute(new Float32Array((MAX_STROKE_POINTS + 1) * 2), 1));
    geo.setAttribute('aCap', new THREE.BufferAttribute(new Float32Array((MAX_STROKE_POINTS + 1) * 2), 1)); // 0 = 線の上, 1 = 丸い端のいちばん先
    geo.setIndex(new THREE.BufferAttribute(strokeIndex, 1));
    geo.setDrawRange(0, 0);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms: {
          uClock,
          uFlip,
          uCalm,
          uShare: { value: 1 - BEHIND },
          uTint: { value: new THREE.Vector3(1, 1, 1) },
        },
        vertexShader: ENGRAVE_VERT,
        fragmentShader: ENGRAVE_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
    );
    mesh.name = 'stroke';
    mesh.userData.sourceId = sourceId;
    mesh.position.z = 0.1;
    mesh.frustumCulled = false;
    mesh.visible = options.engrave;
    // 同じ線をもう一度、うすく、隠れずに描く。山のうしろでは、こちらだけが透けて見える
    const ghost = new THREE.Mesh(geo, mesh.material.clone());
    ghost.material.depthTest = false;
    ghost.frustumCulled = false;
    ghost.name = 'ghost';
    mesh.add(ghost);
    // その人の色(スマホの画面と同じ色)。色が無ければライム
    const color = typeof hue === 'number' ? new THREE.Color().setHSL(hue, 0.9, 0.6) : LIME.clone();
    const glow = typeof hue === 'number' ? glowOf(color) : color;
    const tintC = WHITE.clone().lerp(color, 0.45); // 焼き付いた直後の光に混ざる、その人の色
    mesh.material.uniforms.uTint.value.set(tintC.r, tintC.g, tintC.b);
    ghost.material.uniforms = { uClock, uFlip, uCalm, uTint: mesh.material.uniforms.uTint, uShare: { value: BEHIND } };
    // 尾: やわらかい光の玉を軌跡に沿って重ねる(帯にすると、急に曲がった所でギザギザになるため)
    const tail = new THREE.InstancedMesh(
      haloGeo,
      new THREE.MeshBasicMaterial({
        map: softTex,
        color: WHITE.clone().lerp(color, TAIL_TINT),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
      Math.ceil(TAIL_MAX / TAIL_STEP) + 2
    );
    tail.setColorAt(0, WHITE); // 玉ごとの明るさを持たせる(後から作るとシェーダーに反映されないため最初に用意)
    tail.count = 0;
    tail.name = 'tail';
    tail.position.z = 0;
    tail.frustumCulled = false;
    const head = createHead({ color, dotTex, PR, radius: AVOID_R / 1.04 });
    head.points.position.set(p.x, p.y, 0.5);
    scene.add(mesh, tail, head.points);
    const s: Stroke = {
      sourceId,
      owner: ownerOf(sourceId),
      color,
      glow,
      tone: toneOf(hue),
      hue: hue ?? 0.24,
      tint: WHITE.clone().lerp(color, 0.3),
      seed: Math.random() * 100,
      mesh,
      tail,
      head,
      pos: p.clone(),
      vel: new THREE.Vector3(),
      mv: new THREE.Vector3(),
      target: p.clone(),
      ahead: [],
      ending: false,
      pts: [],
      lineFrom: 0,
      dissIdx: 0,
      active: true,
      gliding: 0,
      ended: 0,
      mark: { x: p.x, y: p.y },
      lastMsg: performance.now(),
      mode: null,
      wet: p.y < FLOOR_Y,
      sink: false,
      plunge: false,
      riseT0: 0,
      splatT0: 0,
      sinkT0: 0,
      press: 0,
      lastHit: 0,
      lastBurst: 0,
      speed: 0,
      way: 0,
      heard: { fast: 0, x: 0, y: 0.5, turn: 0 },
      prevSp: 0,
      size: 1,
      b: 1,
      bw: 1,
      tailLen: TAIL_MIN,
      resAcc: 0,
      swell: 1,
      endFast: 0,
      endLen: LINE_CAP,
      trailK: 1,
      ballK: 1,
      dwellK: 1,
      dwell: 0,
    };
    strokes.push(s);
    total++;
    for (let j = 0; j < 160; j++) {
      // 置いた瞬間に、煙がふわっと湧く
      const a = Math.random() * Math.PI * 2,
        r = HEAD_R * Math.random(),
        v = 0.2 + Math.random() * 0.8;
      if (s.wet) bubble(s, p.x, p.y, HEAD_R);
      else smoke.add(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, Math.cos(a) * v, Math.sin(a) * v, s, s.tint);
    }
    return s;
  }
  // 終わりの FLING_LEN が、縦にまっすぐか
  function flung(s: Stroke) {
    const path = [...s.pts.map(({ x, y }) => ({ x, y })), { x: s.pos.x, y: s.pos.y }, ...s.ahead.map(({ x, y }) => ({ x, y }))], end = path[path.length - 1];
    let i = path.length - 1,
      long = 0;
    while (i > 0 && long < FLING_LEN) {
      long += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      i--;
    }
    const wide = end.x - path[i].x,
      high = end.y - path[i].y;
    return long > FLING_LEN * 0.6 && Math.hypot(wide, high) > FLING_STRAIGHT * long && Math.abs(high) > Math.abs(wide);
  }
  function glideStroke(s: Stroke) {
    if (!s.active || s.gliding) return;
    // 縦へ強く放ったとき: 下 = 落ちる, 上 = フワッと浮いてほどける。それ以外は、勢いで少し滑って終わる
    const vy = s.mv.y,
      sp = Math.hypot(s.mv.x, s.mv.y);
    s.endFast = clamp01(sp / FAST); // 速く離すほど、鋭い払いで終わる
    if (s.endFast > FLICK_FROM) sound.flick(...heardAt(s), s.mv.x / sp, s.endFast);
    if (s.wet) {
      // 水の中で離した: 水の抵抗で、すっと止まって溶ける
      s.sink = s.plunge = true;
      s.sinkT0 = performance.now();
      return;
    }
    if (Math.abs(vy) > FLING && Math.abs(vy) > 0.55 * sp && flung(s)) {
      if (vy < 0) s.mode = 'fall';
      else {
        s.mode = 'rise';
        s.riseT0 = performance.now();
        s.mv.y = Math.min(s.mv.y, RISE_V_MAX);
      }
      return;
    }
    s.gliding = performance.now();
    s.target.copy(s.ahead.at(-1) ?? s.target);
    s.target.addScaledVector(s.mv, GLIDE_REACH); // 行き先を少し先へずらし、バネのまま流す
  }
  function endStroke(s: Stroke, deposit = true) {
    if (!s.active) return;
    if (deposit && s.mode === null && !s.wet) depositCloud(s); // 長く止まっていたなら、離した所に粒の集まりが残る
    s.active = false;
    s.gliding = 0;
    s.sink = false;
    s.plunge = false;
    s.ended = performance.now();
    // 抜きをすぼめるので、終わりから endLen の範囲を作り直す。速く離したら長く鋭く(払い)、ゆっくりなら短くまるく(止め)
    const endC = s.pts.length ? s.pts[s.pts.length - 1].c : 0;
    s.endLen = Math.min(LINE_CAP + HARAI_LEN * s.endFast, 0.05 + endC * 0.45); // 短い線が、まるごと細く消えてしまわないように
    let k = s.pts.length - 1;
    while (k > 0 && endC - s.pts[k].c < s.endLen) k--;
    s.lineFrom = Math.max(0, k);
  }
  function dropHead(s: Stroke) {
    if (!s.head) return;
    scene.remove(s.head.points);
    s.head.dispose();
    s.head = null;
  }
  function removeStroke(s: Stroke) {
    endStroke(s, false);
    dropHead(s);
    scene.remove(s.mesh, s.tail);
    s.mesh.geometry.dispose();
    s.mesh.material.dispose();
    (s.mesh.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.dispose();
    s.tail.dispose();
    s.tail.material.dispose();
  }

  function updateStroke(s: Stroke, dt: number, now: number) {
    if (s.active && !s.gliding && s.mode === null && now - s.lastMsg > LOST) {
      if (active.get(s.sourceId) === s) active.delete(s.sourceId);
      glideStroke(s); // end が届かなかったものとして、終わらせる
    }
    if (s.gliding && (s.mv.length() < GLIDE_STOP || now - s.gliding > GLIDE_MAX)) endStroke(s);
    if (s.ahead.length && !s.gliding) {
      // 届いた点を、描いた順にたどる
      s.target.copy(s.ahead.shift()!);
      if (s.ending && s.ahead.length <= 2) glideStroke(s);
    }
    if (s.active) {
      const px = s.pos.x,
        py = s.pos.y;
      const steps = Math.ceil(dt / (1 / 120)), // フレームが重くてもバネが暴れないよう、細かく刻む
        h = dt / steps,
        k = SPRING_W * SPRING_W,
        c = 2 * SPRING_DAMP * SPRING_W;
      const floorTop = FLOOR_Y + (FLOOR_REST_Y - FLOOR_Y) * Math.max(1, s.ballK); // 玉の底が床に着く高さ(ふくらんだ玉は、そのぶん高い所で止まる)
      let hit = 0; // 床に当たった瞬間の、落ちる速さ
      for (let i = 0; i < steps; i++) {
        if (s.sink) {
          // 水の中: 強い抵抗で、すぐ遅くなる
          const dr = Math.exp(-WATER_DRAG * h);
          s.mv.y *= dr; // 重力は掛けない(進む向きが変わらず、線がまっすぐのまま遅くなる)
          s.mv.x *= dr;
        } else if (s.mode === 'fall' || s.plunge) {
          // 落下: 重力だけ(指はもう離れている)
          s.mv.y -= GRAVITY * h;
          s.mv.x *= Math.exp(-0.6 * h);
        } else if (s.mode === 'rise') {
          // 浮上: 強い抵抗と浮力で、ゆっくり昇る
          const dr = Math.exp(-2.2 * h);
          s.mv.x *= dr;
          s.mv.y = s.mv.y * dr + RISE_BUOY * h;
        } else {
          s.mv.x += (k * (s.target.x - s.pos.x) - c * s.mv.x) * h;
          s.mv.y += (k * (s.target.y - s.pos.y) - c * s.mv.y) * h;
        }
        s.pos.x += s.mv.x * h;
        s.pos.y += s.mv.y * h;
        if (s.plunge) {
          // 落ちた線は、止まらずに水面を突き抜ける。水の抵抗は、線が水面より下へ入ってから効かせる(手前で折れないように)
          if (!s.sink && s.pos.y < FLOOR_Y) {
            s.sink = true;
            s.sinkT0 = now;
          }
        } else if (s.mode === 'fall' && s.pos.y < floorTop) {
          hit = Math.max(hit, -s.mv.y);
          s.plunge = true;
        }
      }
      if (hit > 0 && s.mode === 'fall') {
        // 落ちて床に当たった: 玉がつぶれて粒にほどけ、冠のように飛び散る
        splash(s, hit, 1);
        s.mode = 'splat';
        s.splatT0 = now;
        s.sinkT0 = now; // 線は終わらず、水の中を進み続ける(水に入った時刻は、入った時に更新する)
      } else if (!s.plunge && s.wet !== s.pos.y < FLOOR_Y + (s.wet ? CROSS : -CROSS)) {
        // 指で水面を越えた: 入れば、谷としぶき。出れば、小さなしぶき
        s.wet = !s.wet;
        if (now - s.lastHit > CROSS_GAP) {
          const [low, high] = s.wet ? CROSS_IN : CROSS_OUT;
          s.lastHit = now;
          splash(s, Math.abs(s.mv.y), low + (high - low) * clamp01(Math.abs(s.mv.y) / CROSS_FAST), false);
        }
      }
      if (s.sink) s.wet = true;
      s.vel.set((s.pos.x - px) / dt, (s.pos.y - py) / dt, 0);
      const speed = s.vel.length();
      s.speed += (speed - s.speed) * Math.min(1, dt * 15);
      // 止まっている時間: 遅いあいだ増え、動くとすぐ減る。止まっている間は、玉の輪郭に粒を置いていく
      if (s.plunge && !s.sink && now - s.sinkT0 > 1500) endStroke(s, false); // 水面へ届かなかった(安全のため)
      if (
        s.sink &&
        (now - s.sinkT0 > SINK_TIME * 1000 || s.pos.y < FLOOR_Y - SINK_MAX || Math.hypot(s.mv.x, s.mv.y) < SINK_STOP)
      )
        endStroke(s, false); // 水の中で止まった
      if (s.mode === null && !s.sink && s.speed < DWELL_SPEED) s.dwell = Math.min(4, s.dwell + dt);
      else s.dwell = Math.max(0, s.dwell - dt * 3);
      if (s.mode === null && !s.wet && s.dwell > 0.25) emitRest(s, dt, now);
      const fast = Math.min(1, s.speed / FAST),
        slow = 1 - fast;
      // 筆圧: ゆっくりで太く、速いと細く、止まって溜めるとさらに太く。少し遅れて追いかける
      // 描き始めは細く、進むほど太くなれる(目や点のような小さい線が、太さでつぶれないように)
      const thickest = BRUSH_THICK * (1 - (1 - CROWD_THICK) * crowd);
      const bwT = Math.min(
        BRUSH_THIN + BRUSH_OPEN * sizeAt(s.pos.y) * (s.pts.at(-1)?.c ?? 0) + BRUSH_DWELL * clamp01(s.dwell / 2),
        thickest + (BRUSH_THIN - thickest) * smooth(clamp01(fast * 1.9)) + BRUSH_DWELL * clamp01(s.dwell / 2),
      );
      // はじく: 速さが上がっている間は、始点が太いまま、先へ向かってぐっと細くなる(本物の筆の払い)
      const acc = clamp01((s.speed - s.prevSp) / Math.max(dt, 1e-3) / BRUSH_ACC);
      s.prevSp = s.speed;
      const bwF = Math.max(BRUSH_THIN, bwT * (1 - BRUSH_ACC_THIN * smooth(acc))); // 細くなっても、セーバーの太さより下へは行かない
      s.bw += (bwF - s.bw) * Math.min(1, dt * (bwF < s.bw ? BRUSH_FLICK : BRUSH_FOLLOW));
      if (s.wet) s.bw = Math.min(s.bw, WET_THICK);
      if (s.mode === 'fall' || s.plunge) s.bw = BRUSH_THIN; // 落ちて水へ突き抜ける線は、一定の細さのまま(速さのゆれで幅がガタつかないように)
      // 軌跡の輪: 速いと細く(すぐ)、長く止まると大きく(ゆっくり)。玉もそれに合わせて、止まると少しふくらむ
      const dwellT = smooth(clamp01((s.dwell - 0.3) / 2.5));
      const dwellKT = 1 + (TRAIL_DWELL_K - 1) * dwellT;
      const fastKT = 1 - (1 - TRAIL_FAST_K) * smooth(clamp01(fast * 1.5));
      const trailT = dwellKT * fastKT;
      s.dwellK += (dwellKT - s.dwellK) * Math.min(1, dt * (dwellKT < s.dwellK ? TRAIL_SHRINK : TRAIL_GROW));
      s.trailK += (trailT - s.trailK) * Math.min(1, dt * (trailT < s.trailK ? TRAIL_SHRINK : TRAIL_GROW));
      s.ballK += (1 + (BALL_DWELL_K - 1) * dwellT - 0.12 * fast - s.ballK) * Math.min(1, dt * 4);
      s.tailLen += (TAIL_MIN + (TAIL_MAX - TAIL_MIN) * Math.min(1, fast * 2) - s.tailLen) * Math.min(1, dt * 4); // 速いほど尾が伸びる

      const last = s.pts[s.pts.length - 1];
      const d = last ? Math.hypot(s.pos.x - last.x, s.pos.y - last.y) : Infinity;
      if (d > 0.025 && s.pts.length < MAX_STROKE_POINTS) {
        s.lineFrom = Math.min(s.lineFrom, Math.max(0, s.pts.length - 2));
        s.b += ((s.wet ? 0.8 : 0.25 + Math.pow(slow, 1.5) * 0.75) - s.b) * 0.25; // ゆっくり描いた所ほどくっきり、速い所はかすれる
        s.pts.push({
          x: s.pos.x,
          y: s.pos.y,
          b: s.b,
          bw: s.bw, // その点での筆の太さ
          c: last ? last.c + d : 0,
          t: uClock.value,
        });
        if (last && !s.wet) {
          s.resAcc += d * SMOKE_PER_UNIT * (1 - (1 - CROWD_SMOKE) * crowd);
          const n = Math.floor(s.resAcc);
          s.resAcc -= n;
          spawnSmoke(s, last.x, last.y, s.pos.x, s.pos.y, n, slow, last.c + d);
        }
      }
      if (!s.wet && acc > STRIKE_ACC && s.speed > STRIKE_MIN_SPEED && now - s.lastBurst > STRIKE_GAP) {
        s.lastBurst = now;
        strike(s, acc); // ギュイン: はじいた瞬間の円錐状の衝撃
      }
      if (s.wet) emitBubbles(s, speed, dt);
      else {
        emitTail(s, speed, dt);
        emitRim(s, dt);
        emitWake(s, dt); // ぶぉっ: 玉のふちから後ろへ流れる航跡
      }
      if (s.mode === 'rise') {
        // 浮かびながら、雲のようにもくもくと煙をふくらませる
        const kk = clamp01((now - s.riseT0) / 1000 / RISE_TIME);
        const n = Math.floor(dt * 110 * (0.3 + kk) + Math.random());
        const Rb = AVOID_R * s.size * 0.9;
        for (let j = 0; j < n; j++) {
          const a = Math.random() * Math.PI * 2,
            rr = Rb * Math.sqrt(Math.random()),
            o = 0.3 + Math.random() * 0.9;
          smoke.add(s.pos.x + Math.cos(a) * rr, s.pos.y + Math.sin(a) * rr, Math.cos(a) * o, Math.sin(a) * o + 0.6, s, s.tint, { buoy: 1 });
        }
      }
    } else if (s.swell > 0 && s.mode !== 'splat') {
      s.swell = Math.max(0, s.swell - dt * 1.6); // 離すと尾がすっと縮む
    }

    if (s.head) {
      const { head } = s;
      s.size = sizeAt(s.pos.y);
      const [seenX, seenY] = wobbleAt(s.pos.x, s.pos.y, uClock.value);
      head.points.position.set(seenX, seenY, DRAW_Z);
      head.points.scale.setScalar(s.size * s.ballK);
      head.update(now * 0.001, s.pos, Math.min(1, s.speed / FAST), s.size, s.size * s.ballK);
      if (s.mode === 'splat') {
        // 落ちた玉: 一瞬でつぶれ、つぶれたまま粒にほどけて広がる。尾は縮む
        const el = (now - s.splatT0) / 1000,
          kd = clamp01(el / SPLAT_TIME);
        s.press = smooth(clamp01(el / 0.08)) * (1 - 0.5 * kd);
        head.setDissolve(smooth(kd));
        s.swell = Math.max(0, s.swell - dt * 1.7);
        if (kd >= 1) {
          s.mode = null;
          s.swell = 0;
        }
      } else s.press *= Math.exp(-7 * dt);
      head.setPress(s.press);
      if (s.mode === 'rise') {
        // 浮上: 殻がほどけて薄れ、ほどけきったら玉は消える
        const kd = clamp01((now - s.riseT0) / 1000 / RISE_TIME);
        head.setDissolve(smooth(kd));
        if (kd >= 1) {
          s.mode = null;
          endStroke(s);
          s.swell = 0;
        }
      }
      head.setOpacity(s.swell * lightAt(s.pos.y) * calmAt(s.pos.y) * deepAt(s.pos.y) * uCalm.value);
      if (!s.active && s.swell === 0) dropHead(s);
    }

    if (s.lineFrom < s.pts.length) buildLine(s);
    if (options.engrave) dissolveLine(s);
    if (s.swell > 0 || s.tail.visible) buildTail(s);
  }

  // 残る「軌道」の線。変わった所(新しい点と、抜きのすぼまり)だけ作り直す
  function buildLine(s: Stroke) {
    const pts = s.pts,
      n = pts.length;
    const { attributes } = s.mesh.geometry,
      [pos, bornA, bA, capA] = ['position', 'aBorn', 'aB', 'aCap'].map((name) => attributes[name].array as Float32Array);
    // 鋭く折り返す所は、帯の幅を 0 へ絞る(向きが不安定になって、棒や板が突き出さないように)。前後の絞りとなめらかに平均する
    const turnAt = (j: number) => {
      if (j < 2 || j > n - 3) return 1; // 両端は絞らない
      const ax = pts[j].x - pts[j - 2].x,
        ay = pts[j].y - pts[j - 2].y,
        bx = pts[j + 2].x - pts[j].x,
        by = pts[j + 2].y - pts[j].y;
      const la = Math.hypot(ax, ay),
        lb = Math.hypot(bx, by);
      if (la < 1e-4 || lb < 1e-4) return 1;
      const c = (ax * bx + ay * by) / (la * lb);
      return smooth(clamp01((c + 0.2) / 0.8));
    };
    for (let i = Math.max(0, s.lineFrom - 3); i < n; i++) {
      const { nx, ny } = normalAt(pts, i);
      const pinch = (turnAt(i - 1) + 2 * turnAt(i) + turnAt(i + 1)) / 4;
      const p0 = pts[i],
        endC = pts[n - 1].c;
      // 抜き: ゆっくり離したら丸いまま(止め)、速く離すほど細く鋭く(払い)
      let taper = 1;
      if (!s.active) taper = 1 - smooth(s.endFast) * (1 - Math.pow(Math.min(1, (endC - p0.c) / s.endLen), 1.2));
      const p = pts[i],
        k = i * 6;
      // 描く位置は、前後の点となめらかに平均する(指のぶれが、ギザギザにならないように)。両端は元の位置
      let cx = p.x,
        cy = p.y;
      if (i >= 2 && i <= n - 3) {
        cx = (pts[i - 2].x + 2 * pts[i - 1].x + 3 * p.x + 2 * pts[i + 1].x + pts[i + 2].x) / 9;
        cy = (pts[i - 2].y + 2 * pts[i - 1].y + 3 * p.y + 2 * pts[i + 1].y + pts[i + 2].y) / 9;
      }
      let bw = p.bw; // 筆の太さも、位置と同じくなめらかに平均する(段がつかないように)
      if (i >= 2 && i <= n - 3)
        bw = (pts[i - 2].bw + 2 * pts[i - 1].bw + 3 * p.bw + 2 * pts[i + 1].bw + pts[i + 2].bw) / 9;
      const w = ENGRAVE_GLOW * sizeAt(p.y) * taper * bw * pinch;
      pos[k] = cx + nx * w;
      pos[k + 1] = cy + ny * w;
      pos[k + 2] = 0;
      pos[k + 3] = cx - nx * w;
      pos[k + 4] = cy - ny * w;
      pos[k + 5] = 0;
      bornA[i * 2] = bornA[i * 2 + 1] = p.t;
      bA[i * 2] = bA[i * 2 + 1] = (0.35 + 0.65 * p.b) * (0.65 + 0.35 * lightAt(p.y)) * calmAt(p.y);
      capA[i * 2] = capA[i * 2 + 1] = Math.max(0, 1 - p.c / Math.max(BRUSH_IN, w)); // 始まりも、幅と同じ長さで丸く閉じる
      if (i === n - 1) {
        // 丸い先端: 最後の点から、進む向きへ、幅と同じだけのばす
        for (let j = 0; j < 6; j += 3) {
          pos[k + 6 + j] = pos[k + j] + ny * w;
          pos[k + 7 + j] = pos[k + 1 + j] - nx * w;
          pos[k + 8 + j] = 0;
        }
        bornA[n * 2] = bornA[n * 2 + 1] = p.t;
        bA[n * 2] = bA[n * 2 + 1] = bA[i * 2];
        capA[n * 2] = capA[n * 2 + 1] = 1;
      }
    }
    const first = Math.max(0, s.lineFrom - 3) * 2,
      count = (n + 1) * 2 - first;
    s.lineFrom = n;
    // 変わった所だけを GPU へ送る
    for (const name of ['position', 'aBorn', 'aB', 'aCap']) {
      const attribute = attributes[name] as THREE.BufferAttribute;
      attribute.addUpdateRange(first * attribute.itemSize, count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    s.mesh.geometry.setDrawRange(0, n > 1 ? n * 6 : 0);
  }
  // 線が消え始めた点から順に、その点がいま居る場所(シェーダーと同じ渦で流された先)に、煙の粒を湧かせる。
  // 線が本当に粒へほどけて、そのまま煙として漂い、フワッと消える
  function dissolveLine(s: Stroke) {
    const pts = s.pts,
      sec = uClock.value;
    while (s.dissIdx < pts.length && sec - pts[s.dissIdx].t > ENGRAVE_FADE_START) {
      const p = pts[s.dissIdx++];
      if (p.y < FLOOR_Y) {
        bubble(s, p.x, p.y, 0.25); // 水の中の線は、泡になってほどける
        continue;
      }
      if (p.y < FLOOR_Y + 0.15) continue; // 粒が水面に張りつかないように
      for (let j = 0; j < Math.max(1, Math.round(ENGRAVE_TO_DUST * (1 - (1 - CROWD_SMOKE) * crowd))); j++) {
        const a = Math.random() * Math.PI * 2,
          r = ENGRAVE_GLOW * sizeAt(p.y) * Math.random() * 0.9,
          o = 0.4 + Math.random() * 0.8; // 線の形からふわっと散る
        smoke.add(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, Math.cos(a) * o, Math.sin(a) * o, s, s.tint, { buoy: 0.4 + Math.random() * 0.5, bright: 1.6, late: Math.random() * 0.8 - 0.8 });
      }
    }
  }
  function normalAt(pts: Point[], i: number) {
    // 進行方向に垂直な向き
    const n = pts.length,
      a = pts[Math.max(0, i - 2)],
      b = pts[Math.min(n - 1, i + 2)];
    const nx = -(b.y - a.y),
      ny = b.x - a.x,
      len = Math.hypot(nx, ny) || 1;
    return { nx: nx / len, ny: ny / len };
  }

  // 光る尾(頭の残像)。頭から軌跡をさかのぼり、TAIL_STEP ごとに光の玉を置く。
  // 玉は頭の光の円と同じ太さから、尾の先へまっすぐ小さく薄くなる(逆三角形)。丸いので、曲がってもギザギザにならない
  function buildTail(s: Stroke) {
    const pts = s.pts,
      n = pts.length;
    s.tail.visible = s.swell > 0 && n >= 1;
    if (!s.tail.visible) return;
    const max = s.tail.instanceMatrix.count;
    let count = 0,
      dist = 0,
      next = 0; // 次に玉を置く距離
    // 頭(今の位置)から古い点へさかのぼる
    let ax = s.pos.x,
      ay = s.pos.y;
    for (let i = n - 1; i >= -1 && count < max; i--) {
      const bx = i >= 0 ? pts[i].x : ax,
        by = i >= 0 ? pts[i].y : ay;
      const seg = Math.hypot(bx - ax, by - ay);
      while (next <= dist + seg && count < max) {
        const k = seg > 0 ? (next - dist) / seg : 0;
        const rest = 1 - next / s.tailLen; // 頭 = 1 → 尾の先 = 0
        if (rest <= 0) break;
        const py = ay + (by - ay) * k;
        const w = Math.max(0.03, s.swell * TAIL_W * rest * sizeAt(py));
        const bright = s.swell * Math.pow(rest, 1.3) * (0.85 + Math.random() * 0.15) * lightAt(py) * calmAt(py) * deepAt(py) * uCalm.value; // わずかなちらつき
        const [seenX, seenY] = wobbleAt(ax + (bx - ax) * k, py, uClock.value);
        ps.set(seenX, seenY, DRAW_Z);
        sc.set(w * 2.2, w * 2.2, 1);
        s.tail.setMatrixAt(count, m4.compose(ps, q4, sc));
        // 玉は重なるほど明るくなるので、重なる数(太さ / 間隔)で割って明るさをそろえる
        s.tail.setColorAt(count, tmpB.setScalar(Math.min(1, (bright * TAIL_GAIN * TAIL_STEP) / (2 * w))));
        count++;
        next += TAIL_STEP;
      }
      if (next >= s.tailLen || i < 0) break;
      dist += seg;
      ax = bx;
      ay = by;
    }
    s.tail.count = count;
    s.tail.instanceMatrix.needsUpdate = true;
    s.tail.instanceColor!.needsUpdate = true;
  }

  // --- 速い draw のエフェクト(床への衝撃と同じ質感: 飛んで、遅くなった粒は煙の渦に溶けていく) ---
  function emitTail(s: Stroke, speed: number, dt: number) {
    const count = Math.min(200, Math.floor(1 + speed * dt * P_RATE + Math.random())); // 止まっていても少しこぼれる。速いほど多い
    const sp = speed || 1,
      nx = -s.vel.y / sp,
      ny = s.vel.x / sp;
    const spread = HEAD_R + Math.min(1, speed / FAST) * 0.9;
    for (let j = 0; j < count; j++) {
      const side = (Math.random() - 0.5) * spread; // 進行方向の左右へ広がる
      dust.add(
        s.pos.x + (Math.random() - 0.5) * HEAD_R * 1.6,
        s.pos.y + (Math.random() - 0.5) * HEAD_R * 1.6,
        s.vel.x * 0.06 + nx * side + (Math.random() - 0.5) * 0.2,
        s.vel.y * 0.06 + ny * side + (Math.random() - 0.5) * 0.2,
        0.8 + Math.random() * 1.8,
        Math.random() < 0.3 ? s.glow : null
      );
    }
  }
  // 泡: 水の中の線のまわりから湧いて、昇る
  function bubble(s: Stroke, x: number, y: number, wide: number) {
    const a = Math.random() * Math.PI * 2,
      r = wide * Math.sqrt(Math.random()),
      v = Math.random() * 1.6;
    dust.add(x + Math.cos(a) * r, Math.min(FLOOR_Y - 0.05, y + Math.sin(a) * r), Math.cos(a) * v + s.vel.x * 0.05, Math.sin(a) * v + s.vel.y * 0.05, 0.7 + Math.random() * 1.7, Math.random() < 0.8 ? s.glow : null, -(0.3 + 0.7 * Math.random()));
  }
  function emitBubbles(s: Stroke, speed: number, dt: number) {
    const n = Math.min(160, Math.floor((BUBBLES[0] + BUBBLES[1] * speed) * dt * crowdK() * s.swell + Math.random()));
    for (let j = 0; j < n; j++) {
      const back = Math.random() * dt;
      bubble(s, s.pos.x - s.vel.x * back, s.pos.y - s.vel.y * back, 0.12 + 0.3 * Math.random());
    }
  }
  const crowdK = () => Math.max(0.3, 1 / (1 + active.size * 0.05)); // 人が多いほど、1 人あたりの量を減らす
  // ぶぉっ: 玉のふちの左右から、後ろ・外へ流れる粒(V 字の航跡)。速いほど多く、長く伸びる
  function emitWake(s: Stroke, dt: number) {
    const fastK = clamp01((s.speed - WAKE_MIN) / (FAST - WAKE_MIN));
    if (fastK <= 0.02) return;
    const n = Math.floor(dt * WAKE_RATE * Math.pow(fastK, 1.3) * crowdK() + Math.random());
    if (!n) return;
    const sp = s.speed || 1,
      hx = s.vel.x / sp,
      hy = s.vel.y / sp,
      nx = -hy,
      ny = hx;
    const R = AVOID_R * s.size * s.ballK * 0.92;
    for (let j = 0; j < n; j++) {
      const side = Math.random() < 0.5 ? -1 : 1,
        back = Math.random(),
        off = R * (0.85 + Math.random() * 0.4),
        out = (1.0 + Math.random() * 3.0) * (0.4 + fastK), // 外へ開く速さ
        drift = sp * (0.05 + Math.random() * 0.17); // 後ろへ流れる速さ
      dust.add(
        s.pos.x + nx * side * off - hx * R * back * 1.1,
        s.pos.y + ny * side * off - hy * R * back * 1.1,
        nx * side * out - hx * drift + (Math.random() - 0.5) * 0.3,
        ny * side * out - hy * drift + (Math.random() - 0.5) * 0.3,
        0.7 + Math.random() * 1.1,
        Math.random() < 0.5 ? s.glow : null,
        WAKE_GRAV
      );
    }
  }
  function emitRim(s: Stroke, dt: number) {
    const pts = s.pts,
      pace = clamp01(s.speed / RIM_FULL);
    if (s.speed < 0.4 || pts.length < 3) return;
    let first = pts.length - 1;
    while (first > 1 && uClock.value - pts[first - 1].t < RIM_BACK) first--;
    const n = Math.floor(dt * (RIM_RATE[0] + (RIM_RATE[1] - RIM_RATE[0]) * pace) * Math.pow(crowdK(), 3) + Math.random()); // 大勢のときは、ぐっと減らす(重くなるため。画面は人数で埋まる)
    for (let j = 0; j < n; j++) {
      const i = Math.max(1, pts.length - 1 - Math.floor((pts.length - first) * Math.pow(Math.random(), 1.6))), // 先端に近いほど多い
        a = pts[i - 1],
        b = pts[i],
        len = Math.hypot(b.x - a.x, b.y - a.y) || 1,
        hx = (b.x - a.x) / len,
        hy = (b.y - a.y) / len,
        side = Math.random() < 0.5 ? -1 : 1,
        far = Math.pow(Math.random(), 3), // 多くは線のそばに。少しだけが、遠くへ
        out = side * (RIM_OUT[0] + (RIM_OUT[1] - RIM_OUT[0]) * far) * (0.45 + 0.55 * pace),
        back = (0.4 + 3.4 * Math.random() * pace) * (1 - 0.5 * far),
        k = Math.random(),
        off = side * (0.04 + 0.1 * Math.random()) * sizeAt(b.y);
      dust.add(
        a.x + (b.x - a.x) * k - hy * off,
        a.y + (b.y - a.y) * k + hx * off,
        -hy * out - hx * back + (Math.random() - 0.5) * 0.7,
        hx * out - hy * back + (Math.random() - 0.5) * 0.7,
        0.5 + Math.random() * 1.1,
        Math.random() < RIM_TONE ? s.glow : null,
        WAKE_GRAV
      );
    }
  }
  // 音の場所: [高さ 0..1, 左右 -1..1]
  const heardAt = (s: Stroke) => [s.pos.y / WORLD_H + 0.5, s.pos.x / (stage.worldW / 2)] as const;
  // ギュイン: はじいた瞬間、後ろへ開く円錐状に粒が噴き出し、背景の流体とまわりの煙が左右へ割れ、画面がわずかに揺れる
  function strike(s: Stroke, acc: number) {
    const sp = s.speed || 1,
      hx = s.vel.x / sp,
      hy = s.vel.y / sp;
    const R = AVOID_R * s.size * s.ballK;
    const n = Math.floor(STRIKE_N * (0.5 + 0.5 * acc) * crowdK());
    for (let j = 0; j < n; j++) {
      const ang = (0.2 + Math.random() * 0.95) * (Math.random() < 0.5 ? -1 : 1), // 真後ろから左右へ開く角度
        c = Math.cos(ang),
        sn = Math.sin(ang),
        dx = -hx * c + hy * sn, // 後ろ向きの単位ベクトルを回す
        dy = -hx * sn - hy * c,
        v = (3 + Math.random() * Math.random() * 12) * (0.5 + acc);
      dust.add(
        s.pos.x + dx * R * (0.9 + Math.random() * 0.25),
        s.pos.y + dy * R * (0.9 + Math.random() * 0.25),
        dx * v + hx * sp * 0.12,
        dy * v + hy * sp * 0.12,
        0.8 + Math.random() * 1.0,
        Math.random() < 0.5 ? s.glow : null,
        WAKE_GRAV
      );
    }
    bursts.push({ x: s.pos.x, y: s.pos.y, hx, hy, tone: s.tone, age: 0, s: 0.6 + 0.6 * acc });
    split(s, 3);
    stage.kick(0.7 * acc * crowdK()); // 画面がわずかに揺れる
    sound.flick(...heardAt(s), hx, 0.35 + 0.65 * acc);
  }
  // 速い玉は、まわりの煙を左右へ割る。boost > 1 = はじいた瞬間
  function split(s: Stroke, boost = 1) {
    const fastK = clamp01((s.speed - PUSH_MIN) / (FAST - PUSH_MIN));
    if (fastK <= 0.03 && boost <= 1) return;
    const sp = s.speed || 1;
    smoke.split(s.pos.x, s.pos.y, s.vel.x / sp, s.vel.y / sp, AVOID_R * s.size * PUSH_R * (boost > 1 ? 1.25 : 1), Math.max(fastK, boost > 1 ? 0.6 : 0) * boost);
  }
  // 床に落ちた: 玉の粒が冠のように外へ・上へ飛び散り、遅くなった粒は煙と同じ渦に乗って流れる。煙が床を這い、
  // 少し遅れてふんわり立ちのぼる。床は波打ち、床の近くの煙は外へ押し出され、カメラが寄る。
  // k = 1 は落下。それより小さいのは、指で水面を越えたとき(fell = false。描いている途中なので、カメラは寄せない)
  function splash(s: Stroke, impact: number, k: number, fell = true) {
    const R = AVOID_R * s.size * 0.96,
      imp = Math.min(1, impact / (fell ? 40 : 55)),
      big = 0.6 + 0.4 * s.size, // 大きい玉(床に近い)ほど、しぶきも多く、勢いよく
      now = performance.now();
    const n = Math.floor(SPLASH_N * k * (0.35 + 0.65 * imp) * big),
      base = (4.0 + impact * 0.28) * big;
    for (let j = 0; j < n; j++) {
      const side = Math.random() < 0.5 ? -1 : 1,
        e = Math.pow(Math.random(), 1.4) * 1.3, // 床からの仰角(低く広がる粒が多く、高く跳ねる粒が少し)
        v = base * (0.2 + Math.random() * 0.9);
      dust.add(
        s.pos.x + side * R * 0.9 * Math.random(),
        FLOOR_Y + 0.02 + Math.random() * 0.25,
        side * Math.cos(e) * v * 1.2,
        Math.sin(e) * v + 0.6,
        1.3 + Math.random() * 1.8,
        Math.random() < 0.35 ? s.glow : null,
        1
      );
    }
    // 床を這う煙
    const m = Math.floor(SPLASH_SMOKE * k * (0.4 + 0.6 * imp) * big);
    for (let j = 0; j < m; j++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      smoke.add(s.pos.x + (Math.random() - 0.5) * R * 2, FLOOR_Y + 0.02 + Math.random() * 0.25, side * (1 + Math.random() * Math.random() * 5) * (0.6 + imp), Math.random() * 0.6, s, s.tint, { buoy: 0.08 });
    }
    // 冠: 上へ・外へ飛んで、渦に乗って巻き上がる煙(ふつうの煙と同じ質感なので、他の表現と溶け合う)
    const c = Math.floor(SPLASH_CROWN * k * (0.35 + 0.65 * imp) * big);
    for (let j = 0; j < c; j++) {
      const side = Math.random() < 0.5 ? -1 : 1,
        e = 0.25 + Math.random() * 1.15,
        v = (1.5 + Math.random() * 3.8) * (0.55 + imp * 0.6) * big;
      smoke.add(s.pos.x + side * R * 0.9 * Math.random(), FLOOR_Y + 0.03 + Math.random() * 0.2, side * Math.cos(e) * v, Math.sin(e) * v, s, s.tint, { buoy: 0.3 + Math.random() * 0.7 });
    }
    // あとから立ちのぼる煙
    if (k >= 0.6) {
      plumes.push({
        x: s.pos.x,
        w: R,
        from: now + PLUME_DELAY * 1000,
        until: now + (PLUME_DELAY + PLUME_TIME) * 1000,
        n: Math.floor(SPLASH_PLUME * (0.35 + 0.65 * imp) * big),
        s,
        done: 0,
      });
    }
    floor.hit(s.pos.x, fell ? 0.45 + 0.55 * imp : 0.12 + 0.83 * k, s.glow);
    smoke.shock(s.pos.x, (0.4 + 0.9 * imp) * k);
    if (k >= 0.6) {
      bursts.push({ x: s.pos.x, y: FLOOR_Y, tone: s.tone, age: 0, s: 0.5 + imp });
      if (fell) stage.focusOn(s.pos.x, imp);
    }
    stage.kick(1.6 * imp * k); // 画面がどんと一度だけ揺れる
    if (k >= 0.6) sound.thud(imp, heardAt(s)[1]);
    else sound.tick(0, heardAt(s)[1]);
  }
  // 遅れて立ちのぼる煙を、時間に合わせて少しずつ出す
  function updatePlumes(now: number) {
    for (let i = plumes.length - 1; i >= 0; i--) {
      const p = plumes[i];
      if (now < p.from) continue;
      const k = clamp01((now - p.from) / (p.until - p.from)),
        want = Math.floor(p.n * (1 - (1 - k) * (1 - k))); // はじめに多く、だんだん少なく
      for (; p.done < want; p.done++) {
        const a = Math.random() * Math.PI,
          rr = p.w * Math.sqrt(Math.random()) * (Math.random() < 0.5 ? -1 : 1);
        smoke.add(p.x + rr, FLOOR_Y + 0.05 + Math.random() * 0.3, Math.cos(a) * 0.5, 0.5 + Math.random() * 1.2, p.s, p.s.tint, { buoy: 0.9 + Math.random() * 0.6 });
      }
      if (k >= 1) plumes.splice(i, 1);
    }
  }
  // 筆跡に沿って煙を湧かせる。(x0, y0) → (x1, y1) の間に n 個
  function spawnSmoke(s: Stroke, x0: number, y0: number, x1: number, y1: number, n: number, slow: number, c1: number) {
    const dx = x1 - x0,
      dy = y1 - y0,
      len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len,
      ny = dx / len;
    // 上へ動いたときは、ふくらんで浮かぶ雲(幅が広く、浮力が強い)。下へ動いたときは、細い筋を残す
    const up = clamp01(s.vel.y / FAST),
      down = clamp01(-s.vel.y / FAST);
    // 速いほど細い糸に、ゆっくりならふくらんだ煙に。場所によって、ふくらんだりくびれたりする(インクや煙のむら)
    const thin = smooth(clamp01((1 - slow - 0.15) / 0.7)),
      bead = 1 - BEAD_AMOUNT + 2 * BEAD_AMOUNT * vnoise(c1 * 1.4 + s.seed),
      shape = 1 - thin + thin * THIN_SPREAD;
    const spread =
      SMOKE_SPREAD *
      (0.6 + slow * 0.7) *
      sizeAt((y0 + y1) / 2) *
      (1 + 0.6 * up - 0.3 * down) *
      shape *
      (0.55 + 0.9 * bead);
    const buoy = (0.2 + 1.3 * up - 0.15 * down) * (1 - 0.5 * thin);
    const cnt = Math.round(n * (0.6 + 0.8 * bead));
    for (let j = 0; j < cnt; j++) {
      const k = Math.random();
      const side = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; // 中心ほど密に(-1..1)
      const out = side * (0.3 + Math.random() * 0.9) * (1 - 0.75 * thin); // 筆跡から外へ広がる速さ(糸は広がらない)
      smoke.add(x0 + dx * k + nx * side * spread, y0 + dy * k + ny * side * spread, nx * out + s.vel.x * 0.04 + (Math.random() - 0.5) * 0.3 * (1 - 0.6 * thin), ny * out + s.vel.y * 0.04 + (Math.random() - 0.5) * 0.3 * (1 - 0.6 * thin), s, s.tint, { buoy });
    }
  }
  // 止まっている間、先端のまわりに粒を置いていく。中心が濃く、外ほどまばら(輪や球の形にはしない)
  function emitRest(s: Stroke, dt: number, now: number) {
    const k = smooth(clamp01((s.dwell - 0.25) / 1.5)),
      n = Math.floor(dt * DWELL_RATE * k * s.dwellK * s.dwellK + Math.random()); // 広いほど、粒も多く
    for (let j = 0; j < n; j++) scatter(s, now, 0.12, 0.9 + 0.8 * Math.random());
  }
  // 離したとき、長く止まっていたなら、粒の集まりを残す。はじめ明るく、灰色に落ち着き、渦にゆっくり崩される
  function depositCloud(s: Stroke) {
    const k = smooth(clamp01((s.dwell - 0.3) / 2.2));
    if (k < 0.05) return;
    const n = Math.floor(CLOUD_N * k * s.dwellK * s.dwellK),
      now = performance.now();
    for (let j = 0; j < n; j++) scatter(s, now, 0.08, 1.0 + 0.9 * Math.random());
  }
  function scatter(s: Stroke, now: number, buoy: number, bright: number) {
    const a = Math.random() * Math.PI * 2,
      far = Math.random() * (0.35 + 0.65 * vnoise(a * 1.6 + s.seed + now * 0.0007)), // 向きによって、遠くまで散る所と散らない所がある
      r = AVOID_R * s.size * s.trailK * 1.5 * far,
      o = 0.15 + Math.random() * 0.7;
    smoke.add(s.pos.x + Math.cos(a) * r, s.pos.y + Math.sin(a) * r, Math.cos(a) * o, Math.sin(a) * o, s, s.tint, { buoy, bright });
  }

  // ---------- 入力 ----------
  function hear(sourceId: string, hue: number | undefined, d: Draw) {
    const current = active.get(sourceId);
    if (d.type === 'clear') return clear(sourceId);
    if (d.type === 'end') {
      if (!current) return;
      current.ahead.push(toWorld(sourceId, d, false));
      current.ending = true;
      if (current.ahead.length <= 3) glideStroke(current); // すぐには終わらず、勢いで少し滑ってから終わる。たまった点があれば、たどりきってから
      active.delete(sourceId);
      return;
    }
    const begins = d.type === 'start' || !current,
      p = toWorld(sourceId, d, begins);
    if (begins) {
      // 描いている途中から届き始めても(画面をあとから開いた・つなぎ直した)、そこから描く
      if (current) endStroke(current);
      const s = newStroke(p, sourceId, hue);
      active.set(sourceId, s);
      sound.tick(...heardAt(s), TOUCH); // 触れた瞬間に、小さく応える
      return;
    }
    current.ahead.push(p); // 筆先はこの位置を追いかける
    current.lastMsg = performance.now();
  }
  function leave(sourceId: string) {
    const s = active.get(sourceId);
    if (s) endStroke(s);
    active.delete(sourceId);
    anchors.delete(sourceId);
  }
  // ある端末の線と煙だけを消す
  function clear(sourceId: string) {
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokes[i].sourceId !== sourceId) continue;
      removeStroke(strokes[i]);
      strokes.splice(i, 1);
    }
    active.delete(sourceId);
    anchors.delete(sourceId);
    smoke.erase(ownerOf(sourceId));
  }

  // ---------- 毎フレーム ----------
  function update(dt: number, now: number) {
    uClock.value = now * 0.001;
    crowd += (1 - Math.exp(-Math.max(0, active.size - 1) / CROWD) - crowd) * Math.min(1, dt * 3); // ゆっくり変えて、切り替わりを見せない
    uCalm.value = 1 - (1 - CROWD_LIGHT) * crowd;
    smoke.setCalm(1 - (1 - CROWD_HAZE) * crowd);
    const drawing: Drawing[] = []; // 音にする、描いている人
    for (let i = strokes.length - 1; i >= 0; i--) {
      const s = strokes[i];
      // 電波が悪くて点がたまったら、その分だけ早送りする。点は捨てないので、形は変わらない
      const waiting = s.gliding ? 0 : s.ahead.length;
      for (let n = Math.min(CATCH_UP, Math.max(1, Math.ceil(waiting / 2.5))); n > 0; n--) updateStroke(s, dt, now);
      // 終わってしばらく経った線は片づける
      if (!s.active && !s.head && now - s.ended > ENGRAVE_LIFE * 1000) {
        removeStroke(s);
        strokes.splice(i, 1);
      }
      if (s.wet) s.mark = { x: s.pos.x, y: s.pos.y };
      if (!s.active) continue;
      if (!s.wet) smoke.avoid(s.pos.x, s.pos.y, s.vel.x, s.vel.y, AVOID_R * s.size * s.trailK);
      if (s.sink) continue;
      if (!s.wet) split(s);
      const [y, x] = heardAt(s),
        way = Math.atan2(s.vel.y, s.vel.x),
        bend = Math.abs(Math.atan2(Math.sin(way - s.way), Math.cos(way - s.way))) / dt; // 曲がる速さ(ラジアン/秒)
      s.way = way;
      s.heard.fast = Math.min(1, s.speed / FAST);
      s.heard.turn += (Math.min(1, bend / TURN_FULL) - s.heard.turn) * Math.min(1, dt * 14);
      Object.assign(s.heard, { x, y });
      drawing.push(s.heard);
    }
    crowdHeads(heads().length, dt);
    updatePlumes(now);
    sound.update(drawing);
  }
  // 背景の流体を押すもの: 衝撃の一瞬(左右へ飛ぶ、見えない頭を 2 つ)と、描いている頭
  function movers(dt: number): Mover[] {
    const out: Mover[] = [];
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.age += dt;
      if (b.age > 0.35) {
        bursts.splice(i, 1);
        continue;
      }
      const k = (1 - b.age / 0.35) * b.s;
      for (const way of [-1, 1]) {
        if (b.hx !== undefined && b.hy !== undefined) {
          // 空中の衝撃: 進む向きの左右へ、背景の流体を割る
          const nx = -b.hy * way,
            ny = b.hx * way,
            far = 0.5 + b.age * 5;
          out.push({ tone: b.tone, pos: { x: b.x + nx * far, y: b.y + ny * far }, vel: { x: (nx * 14 + b.hx * 4) * k, y: (ny * 14 + b.hy * 4) * k } });
        } else out.push({ tone: b.tone, pos: { x: b.x + way * (0.4 + b.age * 6), y: b.y + 0.5 }, vel: { x: way * 12 * k, y: 3 * k } });
      }
    }
    return [...out, ...heads()].slice(0, 60);
  }
  const heads = () => strokes.filter((s) => s.head).slice(0, 64);

  return {
    hear,
    leave,
    update,
    movers,
    // 地面を照らす、線の新しい部分
    marks: () =>
      strokes
        .filter((s) => s.active && !s.wet)
        .map((s) => {
          const from = s.mark;
          s.mark = { x: s.pos.x, y: s.pos.y };
          return { from: { x: from.x, y: belowAt(from.y) }, to: { x: s.pos.x, y: belowAt(s.pos.y) }, y: s.pos.y, color: s.glow };
        }),
    // 水の中にいる線(水面の映り込みを、そこだけ薄くするため)
    divers: () => strokes.filter((s) => s.wet && s.swell > 0).map((s) => ({ x: s.pos.x, k: s.swell * clamp01((FLOOR_Y - s.pos.y) / 0.5) })),
    // 水に映る姿を描く間。水の中にあるものは、映らない
    flip(on: boolean) {
      uFlip.value = on ? 1 : 0;
      for (const s of strokes) {
        if (s.wet) {
          if (s.head) s.head.points.visible = !on;
          if (s.swell > 0) s.tail.visible = !on;
        } else {
          // 頭と尾は、線と同じ遠さの所に映す
          const off = on ? mirrorAt(s.pos.y) - s.pos.y : 0;
          s.tail.position.y = off;
          if (s.head) s.head.points.position.y = s.pos.y + off;
        }
      }
    },
    // 航跡の発生源(速いほど多く出る)
    emitters: () => heads().filter((s) => !s.wet).map((s) => ({ x: s.pos.x, y: s.pos.y, vx: s.vel.x, vy: s.vel.y, hue: s.hue, rate: 0.25 + 0.75 * Math.min(1, s.speed / FAST) })),
    // 近くの粒を照らす光。強い順
    lights: () =>
      heads()
        .map((s) => ({ x: s.pos.x, y: s.pos.y, r: LIGHT_R * s.size, power: s.swell * lightAt(s.pos.y) * calmAt(s.pos.y) * (0.7 + 0.3 * Math.min(1, s.speed / FAST)) }))
        .filter((light) => light.power > 0.01)
        .sort((a, b) => b.power - a.power),
    // カメラに伝える、みんなの勢い
    motion() {
      let activity = 0;
      const falling = strokes.filter((s) => s.active && s.mode === 'fall');
      for (const s of strokes) if (s.active && s.head) activity += Math.min(1, s.speed / FAST);
      return {
        activity,
        falling: falling.length
          ? { x: falling.reduce((sum, s) => sum + s.pos.x, 0) / falling.length, near: Math.max(...falling.map((s) => clamp01(1 - (s.pos.y - FLOOR_Y) / 8))) }
          : null,
      };
    },
    at: (sourceId: string) => active.get(sourceId)?.pos ?? null, // その人の頭の場所
    places: () => [...active.values()].map((s) => s.pos),
    empty: () => !strokes.length,
    total: () => total, // これまでに描かれた線の数
  };
}
