import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { createFloor, FLOOR_Y } from './floor.js';
import { createFluidField, createWake } from './fluid-field.js';
import { createHead } from './head.js';
import { LIME, glowOf, toneOf } from './tones.js';
import { createShakeField } from './shake-field.js';
import { createVoiceBurst } from './voice-burst.js';

// 共有画面とスマホの両方で使う描画と音。
// receive(event, data) に入力を渡す。data.sourceId で端末を区別する(スマホ自身は 'local')。
export function createExperience() {
  const glows = new Map(); // sourceId → その人の粒の光 { hot: 湧いた直後, rest: 落ち着いたあと }
  const WHITE = new THREE.Color(0xf2f2f2);
  const BG = 0x151515;

  // ---------- Scene ----------
  const WORLD_H = 10; // ワールドの高さ(横幅は画面比率で決まる)
  // 光のにじみがあるときは、別の画像に描いてから画面へ写すので、画面側のアンチエイリアスは働かない(重くなるだけなので切る)
  const renderer = new THREE.WebGLRenderer({ antialias: new URLSearchParams(location.search).get('bloom') === '0' });
  // 描画解像度は常に 2 倍(スーパーサンプリング)。1 ピクセル以下の細かい粒を、縮小でなめらかに混ぜて「すりつぶした」細かさにする。重い機材は ?pr=1.5 や ?pr=1 で下げる
  const PR = Number(new URLSearchParams(location.search).get('pr')) || 2;
  renderer.setPixelRatio(PR);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  let worldW = WORLD_H;
  let voiceBurst = null; // 声のほとばしり(あとで作る)
  let shakeField = null; // 振りの大地(あとで作る)
  let floorRef = null; // 床(あとで作る)。画面の大きさが変わったら板の幅も合わせる
  // 光のにじみ(ブルーム)。控えめに: しきい値を高くして、いちばん明るい芯だけが光り、点の粒立ちは残す。?bloom=0 で切れる
  const BLOOM_ON = new URLSearchParams(location.search).get('bloom') !== '0';
  const BLOOM_STRENGTH = 0.2; // 光の強さ
  const BLOOM_RADIUS = 0.2; // にじみの広がり(小さいほど締まる)
  const BLOOM_THRESHOLD = 1.0; // これより明るい所だけ光る(煙・背景は光らない)
  const BLOOM_PULSE = 0.2; // みんなが勢いよく動くとき、強さが増える割合
  const BLOOM_MAX = 0.4; // 強さの上限(50 人でも白飛びさせない)
  let composer = null,
    bloomPass = null;
  if (BLOOM_ON) {
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: PR >= 2 ? 0 : 4 });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  }
  // 画面の脈動(みんなの操作の勢いで、画面全体が呼吸する。特定の人は追わない)
  const ZOOM_BASE = 1.08; // 常に少し寄っておく(揺れて端が見えないように)
  const ZOOM_PUSH = 0.2; // みんなが勢いよく動くと、さらに寄る
  const PULSE_GAIN = 0.25; // 勢いの合計がどれだけ早く最大に近づくか(大きいほど少人数でも効く)
  const PULSE_W = 4; // 脈動の速さ
  const PULSE_ZETA = 0.35; // 上がるときの弾み(小さいほど行き過ぎて揺り戻す)
  const SWAY = 0.28; // 脈動が強いときのゆるい揺れ(ワールド単位)
  const ROLL = 0.014; // 脈動が強いときのわずかな傾き(ラジアン)
  const cam = { e: 0, ev: 0 };
  // 水面の映り込み: 床を隠して描いた世界を一度この画像に撮り、床のシェーダーが上下反転して引く。?reflect=0 で切る(重いとき)、?rscale=0.5 で解像度を下げる
  const REFLECT_ON = new URLSearchParams(location.search).get('reflect') !== '0';
  const RSCALE = Number(new URLSearchParams(location.search).get('rscale')) || 1;
  let reflRT = null;
  if (REFLECT_ON) reflRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: PR >= 2 ? 0 : 4 });
  const reflVP = new THREE.Matrix4();
  // カメラの焦点: 落ちている玉の行き先へ少し寄り(先読み)、床に当たった所へぐっと寄って、ゆっくり戻る。
  // 誰の玉でも同じ。人が多いほど弱める(50 人が同時に動いても、画面が振り回されない)
  const focus = { x: 0, k: 0, tx: 0, imp: 0 };
  function focusImpact(x, imp) {
    // すでに寄っている途中なら、行き先を平均して寄り方は控えめに(続けて落ちても、あちこちへ飛ばない)
    const busy = focus.imp > 0.15;
    focus.tx = busy ? (focus.tx + x) / 2 : x;
    focus.imp = busy ? Math.min(1, focus.imp * 0.5 + 0.45) : 0.65 + 0.35 * imp;
  }

  function resize() {
    const w = innerWidth,
      h = innerHeight;
    renderer.setSize(w, h);
    if (composer) composer.setSize(w, h);
    if (reflRT) reflRT.setSize(Math.max(1, Math.floor(w * PR * RSCALE)), Math.max(1, Math.floor(h * PR * RSCALE)));
    worldW = WORLD_H * (w / h);
    camera.left = -worldW / 2;
    camera.right = worldW / 2;
    camera.top = WORLD_H / 2;
    camera.bottom = -WORLD_H / 2;
    camera.updateProjectionMatrix();
    if (floorRef) floorRef.resize(worldW);
    if (voiceBurst) voiceBurst.resize(worldW);
    if (shakeField) shakeField.resize(worldW);
  }
  addEventListener('resize', resize);
  resize();

  const tmpC = new THREE.Color(),
    tmpA = new THREE.Color(),
    tmpB = new THREE.Color(),
    bgColor = new THREE.Color(BG);
  const smooth = (k) => k * k * (3 - 2 * k);

  // ---------- 奥行き: 高さで決まる(+ 離した煙は時間でも沈む) ----------
  // 上へ行くほど奥(小さく暗い)、下の床へ近づくほど手前(大きく明るい)。誰でも上にも下にも行けるので、人によるちがいではなく「いる高さ」のちがい。
  // 落ちる玉は手前へ近づいて大きくなり、浮かぶ玉は遠ざかって小さくなる。離した煙は、さらに時間とともに奥へ沈む
  const AVOID_R = 0.675; // くり抜く穴の半径(光の玉より大きく、まわりに粒の輪ができる)
  const TOP_REF = 4.4; // いちばん奥になる高さ(スマホの上端より少し上)
  const DEPTH_SIZE = [0.25, 2.0]; // 大きさの倍率(奥 = 空の高い所, 手前 = 床の近く)
  const DEPTH_LIGHT = [0.12, 0.95]; // 明るさの倍率(奥, 手前)
  const RECEDE = 40; // 離した煙が時間で奥へ沈みきるまでの秒数
  const SINK_SIZE = 0.7,
    SINK_LIGHT = 0.4; // 沈みきった煙の大きさ・明るさ(沈む前に対する倍率)
  const clamp01 = (k) => Math.min(1, Math.max(0, k));
  const nearAt = (y) => clamp01((TOP_REF - y) / (TOP_REF - FLOOR_Y)); // 1 = 手前(床の近く), 0 = 奥(空の高い所)
  const sizeAt = (y) => DEPTH_SIZE[0] + nearAt(y) * (DEPTH_SIZE[1] - DEPTH_SIZE[0]);
  const lightAt = (y) => DEPTH_LIGHT[0] + nearAt(y) * (DEPTH_LIGHT[1] - DEPTH_LIGHT[0]);
  const zAt = () => -2.9;
  // 玉の底が床に着く高さ。玉の半径は高さで決まるので、y - R(y) = 床 を解けば定数になる(傾きが小さいので 3 回で収束)
  const ballR = (y) => AVOID_R * sizeAt(y) * 0.96;
  let FLOOR_REST_Y = FLOOR_Y + ballR(FLOOR_Y + 1);
  for (let i = 0; i < 3; i++) FLOOR_REST_Y = FLOOR_Y + ballR(FLOOR_REST_Y);

  // 入力は 0..1 の座標。ワールド座標に変換する
  // 真横から見た世界: スマホの縦はそのまま「高さ」。上 = 空の高い所、下 = 床のすぐ上(床に当たるのは、下へ放ったときだけ)
  const TOP_Y = 3.9; // スマホの一番上が着く高さ
  const REACH_Y = FLOOR_REST_Y + 0.12; // スマホの一番下が着く高さ(玉の底が床に着く、ほんの少し上)
  const toWorld = (x, y) => new THREE.Vector3((x - 0.5) * worldW, TOP_Y + (REACH_Y - TOP_Y) * y, 0);

  // =====================================================================
  // Drawing: 彗星(見た目のルールは development のリファレンス: 黒〜グレーの点 + ライムの差し色)
  //   1. 頭(核と光) : 指先に白い核と、ぼんやりした光。速いほど光が大きい。リングはその人の色
  //   2. 尾          : 描いた軌跡そのものが尾になる。核のすぐ後ろが太く明るく、遠いほど細く暗い。
  //                    速いほど尾が長い。離すと尾が縮む。線は残さず、通った跡は煙で見せる
  //   3. 塵の尾      : 核から粒がこぼれ、「太陽風」に少しずつ流されて曲がった尾になる(消える)
  //   4. 塵の跡      : 通った道に細かい点が残る(点描のテクスチャ。ゆっくり描くほど広く散る)
  //   5. 分裂(グオ)  : 速く描くと核が割れて破片が飛び、それぞれ小さな尾を引いて、止まった場所にライムの欠片が残る
  //   背景の星       : 彗星が近くを通ると押し流され、光る。触れた星は明るいまま残る
  // 線・塵の跡・欠片は端末ごとに持ち、「描きなおす」でその端末の分だけ消す
  // =====================================================================
  // 慣性: 頭は指にバネでつながっている。重さがあるので、急に曲がると少し外へふくらみ、止めると少し行き過ぎて戻る
  const SPRING_W = 28; // バネの強さ(大きいほど指にぴったり。小さいほど重くゆったり)
  const SPRING_DAMP = 0.85; // 減衰(1 で行き過ぎなし。小さいほどびよんと揺れる)
  // 指を離したあと: 離した位置の少し先まで勢いで流れて、すっと止まる
  const GLIDE_REACH = 0.01; // 離した瞬間の速さ × この秒数ぶん先まで流れる(大きいほど遠く)
  const GLIDE_STOP = 0.15; // この速さまで落ちたら終わり
  const GLIDE_MAX = 900; // 最長で流れる時間(ms)
  const FAST = 30; // この速さ(ワールド単位/秒)以上を「速い」とする
  const MAX_STROKE_POINTS = 4000,
    MAX_STROKES = 150; // 50人が同時に描いても、すぐには消えない数
  const LINE_W = 0.02; // 残る芯の線の太さ(半分の幅)。大胆な太さは煙の跡で出す
  const HEAD_R = 0.32; // 彗星の頭(光の塊)の大きさ。指で触っている部分なので大きく見せる
  const TAIL_W = HEAD_R * 1.5; // 尾の付け根の太さ(半分の幅)。頭の光の円(= 煙があける穴)と同じにして、境目を出さない
  const TAIL_STEP = 0.06; // 尾の光の玉を置く間隔(小さいほどなめらか)
  const TAIL_GAIN = 1.2; // 尾の明るさ
  const TAIL_MIN = 2.4,
    TAIL_MAX = 5.5; // 尾の長さ(ワールド単位)。ゆっくり → 短い、速い → 長い
  const TAIL_TINT = 0.6; // 尾にその人の色をどれだけ混ぜるか(0 = 白, 1 = その人の色)
  // 刻まれた光の線(engrave): 通った道が、焼き付いたように光り、冷めて細い刻線として残り、ゆっくり消える。?engrave=0 で無し, ?engrave=秒 で寿命
  const ENGRAVE_Q = new URLSearchParams(location.search).get('engrave');
  const ENGRAVE_ON = ENGRAVE_Q !== '0';
  const ENGRAVE_LIFE = Number(ENGRAVE_Q) > 0 ? Number(ENGRAVE_Q) : 1.7; // 消えきるまでの秒数。長いと、振りや声の表現が見えにくくなる
  const ENGRAVE_FADE_START = ENGRAVE_LIFE * 0.76; // ここまではしっかり光り続け、ここから粒にほどけて「フワン」と消える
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
  const BRUSH_DWELL = 0.7; // 止まって溜めたときに足される太さ
  const BRUSH_FOLLOW = 5; // 太くなる速さ(小さいほど、筆圧がゆっくり戻る)
  const BRUSH_FLICK = 18; // 細くなる速さ(大きいほど、はじく瞬間に一気に細くなる)
  const BRUSH_ACC = 140; // この加速(ワールド単位/秒²)で、はじく動きとして最大に効く
  const BRUSH_ACC_THIN = 0.3; // はじく(加速する)ほど、さらに細くなる割合
  const BRUSH_IN = 0.2; // 入り: 細い線でも、この距離をかけて丸く始まる
  const HARAI_LEN = 2.4; // 速く離したときの「払い」: 抜きを、この距離だけ長く、鋭くすぼめる
  // 上下の世界(床は floor.js の FLOOR_Y)。下へ放ると落ちて飛び散り、上へ放つとフワッとほどける
  const GRAVITY = 28; // 落ちる加速(ワールド単位/秒²)
  const FLING = 7; // 離す瞬間の縦の速さがこれ以上で、放ったことにする(下 = 落下, 上 = 浮上)
  const RISE_BUOY = 3; // 浮上中の浮力
  const RISE_V_MAX = 12; // 浮上の初速の上限(画面の外まで飛ばない)
  const RISE_TIME = 1.8; // 浮上してほどけきるまでの秒数
  const PRESS_MIN = 5; // 指で床へ押し付けたとき、この速さ以上でつぶれて小さくはねる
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
  const SHOCK_R = 2.8; // 衝撃が床の煙を押し出す範囲
  // カメラ: 玉が床に落ちる所へ寄って、焦点を合わせる
  const FOCUS_ZOOM = 0.14; // 寄る量(ZOOM_BASE に足す)
  const FOCUS_HOLD = 1.2; // 衝撃の効きが薄れる時間(秒)。止めずに、なめらかに減っていく
  const FOCUS_IN = 1.2,
    FOCUS_OUT = 0.5; // 寄る速さ / 戻る速さ(大きいほど速い。どちらもゆるく)
  const FOCUS_FOLLOW = 0.9; // 横へ向きを変える速さ
  const FOCUS_LEAD = 0.2; // 落ちている最中の、落ちる先への先読みの強さ(0..1)
  const FOCUS_Y = 1.7; // 向ける、床からの高さ
  const FOCUS_PAN = 0.6; // 向けた先へ、画面を寄せる割合(1 = 真ん中に据える。控えめに傾ける)
  // 軌跡の幅: 速いほど細い軌跡、長く止まるほど大きな丸が残る(筆の太さと同じ向き)
  const TRAIL_FAST_K = 0.4; // いちばん速いときの、軌跡の輪の半径の倍率
  const TRAIL_DWELL_K = 1.55; // 長く止まったときの、輪の半径の倍率
  const BALL_DWELL_K = 1.25; // 長く止まったとき、玉そのものがふくらむ倍率
  const TRAIL_SHRINK = 12; // 細くなる速さ(はじく瞬間に一気に)
  const TRAIL_GROW = 2.2; // 大きくなる速さ(ゆっくりふくらむ)
  // 速い draw のエフェクト: 玉のふちから後ろへ流れる航跡、まわりの煙を左右へ割る波、はじいた瞬間の円錐状の衝撃
  const WAKE_MIN = 4; // この速さ(ワールド単位/秒)から航跡が出始める
  const WAKE_RATE = 1100; // 最高速のとき、1 秒あたりに出す粒の数
  const WAKE_GRAV = 0.02; // 航跡の粒の重力(ほぼ 0。遅くなったら渦の流れに乗り移る道を使うための値)
  // 線から吹き出す粒: 描いている間ずっと、刻まれたばかりの線の両側から、その人の色の粒が、進む向きと逆へ流れ出る
  const RIM_RATE = [1300, 7000]; // 1 秒あたりの粒の数 [ゆっくり, 速い]
  const RIM_FULL = 16; // この速さ(ワールド単位/秒)で、いちばん多くなる
  const RIM_BACK = 0.55; // 吹き出すのは、線が刻まれてから、この秒数の間
  const RIM_OUT = [0.7, 7.5]; // 線から離れていく速さ [ふつうの粒, いちばん遠くへ飛ぶ粒]
  const RIM_TONE = 0.8; // その人の色になる粒の割合
  const PUSH_MIN = 8; // この速さから、まわりの煙を左右へ割る
  const PUSH_R = 2.6; // 煙を割る範囲(玉の半径に対する倍率)
  const STRIKE_ACC = 0.45; // この加速(0..1)以上ではじいたとき、衝撃を出す
  const STRIKE_MIN_SPEED = 9; // 衝撃が出る最低の速さ
  const STRIKE_GAP = 320; // 衝撃の最短の間隔(ms)
  const STRIKE_N = 260; // 衝撃で出る粒の数(最大)
  const strokes = [];
  const active = new Map(); // 端末ごとの、描いている途中の線
  let drawActivity = 0,
    strokeTotal = 0;

  // 光と粒のテクスチャ
  const dotTex = (() => {
    // 粒を丸くするためのテクスチャ
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(32, 32, 30, 0, Math.PI * 2);
    g.fill();
    return new THREE.CanvasTexture(c);
  })();

  const softTex = (() => {
    // 尾の光の玉。中心から外へなだらかに消える
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();

  // --- 1, 2. 頭と尾 ---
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
    uniform float uClock;
    varying float vSide, vB, vAge, vY, vCap;
    void main() {
      vSide = aSide;
      vCap = aCap;
      vB = aB;
      vY = position.y;
      vAge = uClock - aBorn;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;
  // ライトセーバーのような断面: はっきりした白い芯 + なめらかな光のふち(その人の色が少し混ざる)。
  // 終わりは、粒にほどけながら少しふくらんで消える
  const ENGRAVE_FRAG = /* glsl */ `
    uniform vec3 uTint;
    varying float vSide, vB, vAge, vY, vCap;
    void main() {
      float heat = exp(-vAge / ${ENGRAVE_HOT_T.toFixed(2)});
      float kf = smoothstep(${ENGRAVE_FADE_START.toFixed(2)}, ${ENGRAVE_LIFE.toFixed(2)}, vAge);
      float d = length(vec2(vSide, vCap)); // 線の中心からの距離。先端では、先へも同じように薄れて、丸く閉じる
      float r = ${(ENGRAVE_W / ENGRAVE_GLOW).toFixed(3)};
      float core = 1.0 - smoothstep(r * 0.75, r, d);
      float halo = exp(-d * d * 6.0) * (1.0 - smoothstep(0.7, 1.0, d));
      vec3 col;
      // 消えるとき: ふちの光が先にやわらかく薄れ、芯は粒が抜けるように少しずつ穴が増え、明るさもなめらかに下がる
      float h = fract(sin(dot(floor(gl_FragCoord.xy * 0.5) + floor(vAge * 6.0), vec2(127.1, 311.7))) * 43758.5453);
      // 水面より下へ入る度合い(0..1)。境目はなめらかにつなぐ
      float dep = max(${FLOOR_Y.toFixed(3)} - vY, 0.0);
      float inW = smoothstep(0.0, 0.3, dep);
      // 水の上: 粒が抜けるように穴が増える(同時に煙の粒が湧く)。水の中: 穴は作らず、なめらかに薄れる(穴だけ残るとギザギザに見えるため)
      float keep = mix(step(h, 1.0 - kf), 1.0 - kf, inW);
      float swell = mix(1.0 + 0.5 * sin(kf * 3.14159), 1.0, inW); // ほどける瞬間、ふわっとふくらむ
      col = (vec3(core * (${ENGRAVE_CORE.toFixed(2)} + ${ENGRAVE_HOT.toFixed(2)} * heat) * (1.0 - 0.4 * inW)) + uTint * halo * (0.28 + 0.4 * heat)) * keep * swell * mix(1.0, ${ENGRAVE_REST.toFixed(2)}, smoothstep(0.25, 1.2, vAge));
      // 水面より下: 深いほど薄れる(線は水の中へ溶けていく)
      col *= mix(1.0, 0.0, smoothstep(0.0, 0.12, dep)); // 水面より下の実物の線は描かない(水の中の姿は、鏡の映り込み 1 本だけにする)
      gl_FragColor = vec4(col * vB, 1.0);
      #include <colorspace_fragment>
    }
  `;

  function newStroke(p, sourceId, hue) {
    if (strokes.length >= MAX_STROKES) {
      // 多すぎたら一番古い線から消す
      const old = strokes.shift();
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
          uClock: resUniforms.uClock,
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
    mesh.visible = ENGRAVE_ON;
    // その人の色(スマホの画面と同じ色)。色が無ければライム
    const color = typeof hue === 'number' ? new THREE.Color().setHSL(hue, 0.9, 0.6) : LIME.clone();
    const glow = typeof hue === 'number' ? glowOf(color) : color;
    glows.set(sourceId, { hot: glow, rest: bgColor.clone().lerp(glow, 0.45) });
    const tintC = WHITE.clone().lerp(color, 0.45); // 焼き付いた直後の光に混ざる、その人の色
    mesh.material.uniforms.uTint.value.set(tintC.r, tintC.g, tintC.b);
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
    // 彗星の頭: 光の先端からこぼれて、通った道に沿って流れる粒(head.js)
    const marker = new THREE.Group();
    const head = createHead({ color, dotTex, PR, radius: AVOID_R / 1.04 });
    marker.add(head.points);
    marker.position.set(p.x, p.y, 0.5);
    scene.add(mesh, tail, marker);
    const s = {
      sourceId,
      color,
      glow, // 粒の光に使う色
      tone: toneOf(hue),
      mesh,
      tail,
      marker,
      head,
      hue: typeof hue === 'number' ? hue : 0.24,
      heading: 0,
      pos: p.clone(),
      vel: new THREE.Vector3(),
      mv: new THREE.Vector3(), // バネの速度
      gliding: 0, // 指を離して滑っている間は、離した時刻
      target: p.clone(),
      pts: [],
      active: true,
      ended: 0,
      speed: 0,
      w: LINE_W,
      size: 1, // 奥行きによる大きさの倍率
      b: 1, // いまの線の明るさ(速さで変わる)
      tailLen: TAIL_MIN,
      resAcc: 0,
      swell: 1,
      lastBurst: 0,
      lineFrom: 0,
      mode: null, // null = 指で操作 / 'fall' = 下へ放って落ちている / 'rise' = 上へ放ってほどけている
      riseT0: 0,
      press: 0, // 床に押し付けられている度合い(0..1)
      lastHit: 0,
      lastMsg: performance.now(), // 最後に点が届いた時刻(end が届かなかったときの見張り用)
      dissIdx: 0, // ここまでの点は、粒にほどけ始めている
      prevSp: 0,
      bw: 1, // いまの筆の太さの倍率(速さ・溜めで変わる)
      endFast: 0, // 離した瞬間の速さ(0..1)。速いほど鋭い「払い」で終わる
      endLen: LINE_CAP, // 抜きをすぼめる距離
      sink: false, // 水面を突き抜けて、水の中を進んでいる
      plunge: false, // 床(水面)に当たって、突き抜けている途中(まだ線の中心は水面より上)
      trailK: 1, // 軌跡の輪の半径の倍率(速いと細く、止まると大きく)
      ballK: 1, // 玉の大きさの倍率(止まると少しふくらむ)
      dwellK: 1,
      sinkT0: 0,
      dwell: 0, // 止まっている秒数(長く止まるほど、玉の形が残る)
      seed: Math.random() * 100,
      tint: WHITE.clone().lerp(color, 0.3), // 煙の色
    };
    strokes.push(s);
    strokeTotal++;
    const now = performance.now();
    for (let j = 0; j < 160; j++) {
      // 置いた瞬間に、煙がふわっと湧く
      const a = Math.random() * Math.PI * 2,
        r = HEAD_R * Math.random(),
        v = 0.2 + Math.random() * 0.8;
      addResidue(
        p.x + Math.cos(a) * r,
        p.y + Math.sin(a) * r,
        Math.cos(a) * v,
        Math.sin(a) * v,
        now,
        sourceId,
        WHITE.clone().lerp(color, 0.3)
      );
    }
    return s;
  }
  function glideStroke(s) {
    if (!s.active || s.gliding) return;
    // 縦へ強く放ったとき: 下 = 落ちる, 上 = フワッと浮いてほどける。それ以外は、勢いで少し滑って終わる
    const vy = s.mv.y,
      sp = Math.hypot(s.mv.x, s.mv.y);
    s.endFast = clamp01(sp / FAST); // 速く離すほど、鋭い払いで終わる
    if (Math.abs(vy) > FLING && Math.abs(vy) > 0.55 * sp) {
      if (vy < 0) s.mode = 'fall';
      else {
        s.mode = 'rise';
        s.riseT0 = performance.now();
        s.mv.y = Math.min(s.mv.y, RISE_V_MAX);
      }
      return;
    }
    s.gliding = performance.now();
    s.target.addScaledVector(s.mv, GLIDE_REACH); // 行き先を少し先へずらし、バネのまま流す
  }
  function endStroke(s, deposit = true) {
    if (!s.active) return;
    if (deposit && s.mode === null) depositCloud(s); // 長く止まっていたなら、離した所に粒の集まりが残る
    s.active = false;
    s.gliding = 0;
    s.sink = false;
    s.plunge = false;
    s.ended = performance.now();
    // 抜きをすぼめるので、終わりから endLen の範囲を作り直す。速く離したら長く鋭く(払い)、ゆっくりなら短くまるく(止め)
    s.endLen = LINE_CAP + HARAI_LEN * s.endFast;
    const endC = s.pts.length ? s.pts[s.pts.length - 1].c : 0;
    let k = s.pts.length - 1;
    while (k > 0 && endC - s.pts[k].c < s.endLen) k--;
    s.lineFrom = Math.max(0, k);
  }
  function dropMarker(s) {
    if (!s.marker) return;
    scene.remove(s.marker);
    s.marker.children.forEach((m) => m.material.dispose());
    s.head.dispose();
    s.marker = null;
  }
  function removeStroke(s) {
    endStroke(s, false);
    dropMarker(s);
    scene.remove(s.mesh, s.tail);
    s.mesh.geometry.dispose();
    s.mesh.material.dispose();
    s.tail.dispose();
    s.tail.material.dispose();
  }

  function updateStroke(s, dt, now) {
    if (s.active && !s.gliding && s.mode === null && now - s.lastMsg > 30000) {
      active.get(s.sourceId) === s && active.delete(s.sourceId);
      glideStroke(s); // end が届かなかったものとして、終わらせる
    }
    if (s.gliding && (s.mv.length() < GLIDE_STOP || now - s.gliding > GLIDE_MAX)) endStroke(s);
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
        } else if (s.pos.y < floorTop && !s.sink) {
          if (s.mv.y < 0) hit = Math.max(hit, -s.mv.y);
          if (s.mode === 'fall') s.plunge = true;
          else {
            // 指で押し付けたときは、床より下へは行かない
            s.pos.y = floorTop;
            if (s.mv.y < 0) s.mv.y = 0;
          }
        }
      }
      if (hit > 0 && s.mode === 'fall') {
        // 落ちて床に当たった: 玉がつぶれて粒にほどけ、冠のように飛び散る
        splash(s, hit, 1);
        s.mode = 'splat';
        s.splatT0 = now;
        s.sinkT0 = now; // 線は終わらず、水の中を進み続ける(水に入った時刻は、入った時に更新する)
      } else if (hit > PRESS_MIN && now - s.lastHit > 140) {
        // 指で床へ押し付けた: 玉はつぶれて、小さくはねる(玉は残る)
        s.lastHit = now;
        s.press = Math.max(s.press, Math.min(1, 0.3 + hit / 40));
        splash(s, hit, 0.22);
      }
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
      if (s.mode === null && !s.sink && s.dwell > 0.25) emitRest(s, dt, now);
      const fast = Math.min(1, s.speed / FAST),
        slow = 1 - fast;
      // 筆圧: ゆっくりで太く、速いと細く、止まって溜めるとさらに太く。少し遅れて追いかける
      const bwT =
        BRUSH_THICK + (BRUSH_THIN - BRUSH_THICK) * smooth(clamp01(fast * 1.9)) + BRUSH_DWELL * clamp01(s.dwell / 2);
      // はじく: 速さが上がっている間は、始点が太いまま、先へ向かってぐっと細くなる(本物の筆の払い)
      const acc = clamp01((s.speed - s.prevSp) / Math.max(dt, 1e-3) / BRUSH_ACC);
      s.prevSp = s.speed;
      const bwF = Math.max(BRUSH_THIN, bwT * (1 - BRUSH_ACC_THIN * smooth(acc))); // 細くなっても、セーバーの太さより下へは行かない
      s.bw += (bwF - s.bw) * Math.min(1, dt * (bwF < s.bw ? BRUSH_FLICK : BRUSH_FOLLOW));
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
        s.b += (0.25 + Math.pow(slow, 1.5) * 0.75 - s.b) * 0.25; // ゆっくり描いた所ほどくっきり、速い所はかすれる
        s.pts.push({
          x: s.pos.x,
          y: s.pos.y,
          w: s.w,
          b: s.b * (0.9 + Math.random() * 0.1),
          lb: s.b, // 線の明るさに使う、ちらつきのない値
          bw: s.bw, // その点での筆の太さ
          c: last ? last.c + d : 0,
          t: now * 0.001, // 置かれた時刻(秒)。刻線の光り方に使う
        }); // c: 始まりからの距離
        if (last && !s.sink) {
          s.resAcc += d * SMOKE_PER_UNIT;
          const n = Math.floor(s.resAcc);
          s.resAcc -= n;
          spawnSmoke(s, last.x, last.y, s.pos.x, s.pos.y, n, slow, now, last.c + d);
        }
      }
      if (!s.sink && acc > STRIKE_ACC && s.speed > STRIKE_MIN_SPEED && now - s.lastBurst > STRIKE_GAP) {
        s.lastBurst = now;
        strike(s, acc, now); // ギュイン: はじいた瞬間の円錐状の衝撃
      }
      if (!s.sink) {
        emitTail(s, speed, dt);
        emitRim(s, dt, now);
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
          addResidue(
            s.pos.x + Math.cos(a) * rr,
            s.pos.y + Math.sin(a) * rr,
            Math.cos(a) * o,
            Math.sin(a) * o + 0.6,
            now,
            s.sourceId,
            s.tint,
            1
          );
        }
      }
    } else if (s.swell > 0 && s.mode !== 'splat') {
      s.swell = Math.max(0, s.swell - dt * 1.6); // 離すと尾がすっと縮む
    }

    if (s.marker) {
      s.size = sizeAt(s.pos.y);
      s.marker.position.set(s.pos.x, s.pos.y, zAt());
      s.marker.scale.setScalar(s.size * s.ballK);
      if (s.active && s.speed > 0.5) {
        // 進む向きへ回す(角度の折り返しに注意して、なめらかに追いかける)
        let da = Math.atan2(s.vel.y, s.vel.x) - s.heading;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        s.heading += da * Math.min(1, dt * 10);
      }
      s.head.update(now * 0.001, s.pos, Math.min(1, s.speed / FAST), s.size, s.size * s.ballK);
      if (s.mode === 'splat') {
        // 落ちた玉: 一瞬でつぶれ、つぶれたまま粒にほどけて広がる。尾は縮む
        const el = (now - s.splatT0) / 1000,
          kd = clamp01(el / SPLAT_TIME);
        s.press = smooth(clamp01(el / 0.08)) * (1 - 0.5 * kd);
        s.head.setDissolve(smooth(kd));
        s.swell = Math.max(0, s.swell - dt * 1.7);
        if (kd >= 1) {
          s.mode = null;
          s.swell = 0;
        }
      } else s.press *= Math.exp(-7 * dt);
      s.head.setPress(s.press);
      if (s.mode === 'rise') {
        // 浮上: 殻がほどけて薄れ、ほどけきったら玉は消える
        const kd = clamp01((now - s.riseT0) / 1000 / RISE_TIME);
        s.head.setDissolve(smooth(kd));
        if (kd >= 1) {
          s.mode = null;
          endStroke(s);
          s.swell = 0;
        }
      }
      s.marker.children.forEach((m) => {
        m.material.opacity = s.swell * lightAt(s.pos.y);
      });
      if (!s.active && s.swell === 0) dropMarker(s);
    }

    if (s.lineFrom < s.pts.length) buildLine(s);
    if (ENGRAVE_ON) dissolveLine(s, now);
    if (s.swell > 0 || s.tail.visible) buildTail(s);
  }

  // 残る「軌道」の線。変わった所(新しい点と、抜きのすぼまり)だけ作り直す
  function buildLine(s) {
    const pts = s.pts,
      n = pts.length;
    const pos = s.mesh.geometry.attributes.position.array;
    const bornA = s.mesh.geometry.attributes.aBorn.array,
      bA = s.mesh.geometry.attributes.aB.array,
      capA = s.mesh.geometry.attributes.aCap.array;
    // 鋭く折り返す所は、帯の幅を 0 へ絞る(向きが不安定になって、棒や板が突き出さないように)。前後の絞りとなめらかに平均する
    const turnAt = (j) => {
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
      bA[i * 2] = bA[i * 2 + 1] = (0.35 + 0.65 * p.lb) * (0.65 + 0.35 * lightAt(p.y));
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
    s.lineFrom = n;
    s.mesh.geometry.attributes.position.needsUpdate = true;
    s.mesh.geometry.attributes.aBorn.needsUpdate = true;
    s.mesh.geometry.attributes.aB.needsUpdate = true;
    s.mesh.geometry.attributes.aCap.needsUpdate = true;
    s.mesh.geometry.setDrawRange(0, n > 1 ? n * 6 : 0);
  }
  // 線が消え始めた点から順に、その点がいま居る場所(シェーダーと同じ渦で流された先)に、煙の粒を湧かせる。
  // 線が本当に粒へほどけて、そのまま煙として漂い、フワッと消える
  function dissolveLine(s, now) {
    const pts = s.pts,
      sec = now * 0.001;
    while (s.dissIdx < pts.length && sec - pts[s.dissIdx].t > ENGRAVE_FADE_START) {
      const p = pts[s.dissIdx++];
      if (p.y < FLOOR_Y + 0.15) continue; // 水の中の点は、粒にせず線のまま溶ける(粒が水面に張りつかないように)
      for (let j = 0; j < ENGRAVE_TO_DUST; j++) {
        const a = Math.random() * Math.PI * 2,
          r = ENGRAVE_GLOW * sizeAt(p.y) * Math.random() * 0.9,
          o = 0.4 + Math.random() * 0.8; // 線の形からふわっと散る
        addResidue(
          p.x + Math.cos(a) * r,
          p.y + Math.sin(a) * r,
          Math.cos(a) * o,
          Math.sin(a) * o,
          now,
          s.sourceId,
          s.tint,
          0.4 + Math.random() * 0.5,
          1.6,
          Math.random() * 0.8 - 0.8
        );
      }
    }
  }
  function normalAt(pts, i) {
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
  function buildTail(s) {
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
        const bright = s.swell * Math.pow(rest, 1.3) * (0.85 + Math.random() * 0.15) * lightAt(py); // わずかなちらつき
        ps.set(ax + (bx - ax) * k, py, zAt());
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
    s.tail.instanceColor.needsUpdate = true;
  }

  // --- 玉の光: 玉を光源にして、近くの軌跡の粒(煙の跡・塵の尾)だけを強く照らす ---
  // ブルームは強くせず(にじむとクリアさが消える)、粒そのものを明るく・白くする。L/(1+L) で頭打ちにするので重なっても白飛びしない
  const MAX_LIGHTS = 24;
  const LIGHT_GAIN = 1.6; // 玉のすぐ近くで、粒が最大で何倍明るくなるか(1 + この値)
  const LIGHT_R = 2.4; // 照らす半径(玉の大きさに対する倍率)
  const lightU = {
    uLights: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4()) },
    uLightN: { value: 0 },
  };
  const LIGHT_DECL = `uniform vec4 uLights[${MAX_LIGHTS}];\nuniform int uLightN;`;
  const LIGHT_APPLY = `
	{
		float L = 0.0;
		for (int i = 0; i < ${MAX_LIGHTS}; i++) {
			if (i >= uLightN) break;
			vec2 d = transformed.xy - uLights[i].xy;
			float f = max(0.0, 1.0 - dot(d, d) / (uLights[i].z * uLights[i].z));
			L += uLights[i].w * f * f * f;
		}
		L = L / (1.0 + L);
		vColor.rgb *= 1.0 + ${LIGHT_GAIN.toFixed(2)} * L;
		vColor.rgb = mix(vColor.rgb, vec3(max(vColor.r, max(vColor.g, vColor.b))), 0.25 * L);
	}`;

  // --- 3. 塵の尾(核からこぼれ、太陽風に流されて曲がる。消える) ---
  const P_MAX = 60000;
  const P_SIZE = 0.7; // 粒の大きさ(px)
  const P_RATE = 80; // 粒の出る量(大きいほど多い)
  const P_FAST_SPEED = 4; // 粒の速さ(ワールド単位/秒)がこれ以上なら「速い」
  const P_SLOW_LIGHT = 1.2,
    P_FAST_LIGHT = 1.8; // 遅い粒は少し暗く、速い粒は明るく
  const WIND_X = 0.25,
    WIND_Y = 0.45; // 太陽風。粒は少しずつこの向きへ流され、尾が曲がる(重さのない粒だけ)
  const GRAV_P = 17; // しぶきの粒にかかる重力
  const BOUNCE = 0.1; // しぶきの粒が床ではね返る強さ
  const SPLASH_GAIN = 1.3; // しぶきの粒の明るさ(ふつうの塵に対する倍率)
  const SPLASH_DRAG = 1.15; // しぶきの粒の空気抵抗。遅くなった粒は、煙と同じ渦の流れに移っていく
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(P_MAX * 3),
    pCol = new Float32Array(P_MAX * 3);
  const pVel = new Float32Array(P_MAX * 2),
    pAge = new Float32Array(P_MAX),
    pLife = new Float32Array(P_MAX),
    pTint = new Array(P_MAX).fill(null), // その人の色(null = 白)
    pGrav = new Float32Array(P_MAX); // 0 = ふつうの塵(太陽風で流れる), 1 = しぶき(重力で落ちる)
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const pSpark = new Float32Array(P_MAX); // 1 = 大きくきらめく粒(約 1 割)
  pGeo.setAttribute('aSpark', new THREE.BufferAttribute(pSpark, 1));
  const makeParticleMat = () => {
    const m = new THREE.PointsMaterial({
      size: P_SIZE * PR,
      sizeAttenuation: false,
      vertexColors: true,
      map: dotTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uLights = lightU.uLights;
      sh.uniforms.uLightN = lightU.uLightN;
      sh.vertexShader = sh.vertexShader
        .replace('uniform float size;', 'uniform float size;\nattribute float aSpark;\n' + LIGHT_DECL)
        .replace('#include <begin_vertex>', '#include <begin_vertex>' + LIGHT_APPLY)
        .replace(
          'gl_PointSize = size;',
          'float ps = size * (1.0 + aSpark);\n\tgl_PointSize = max(ps, 1.0);\n\tvColor.rgb *= min(1.0, ps * ps) * mix(1.0, 0.4, aSpark);' // 1 ピクセル未満の粒は暗くする。きらめく粒(約 1 割)は 2 倍の大きさで、1 粒を暗くする
        );
    };
    return m;
  };
  const pMat = makeParticleMat();
  const particles = new THREE.Points(pGeo, pMat);
  particles.frustumCulled = false;
  particles.position.z = 0.2;
  scene.add(particles);
  let pNext = 0;
  function resetParticles() {
    pAge.fill(1);
    pLife.fill(0);
    for (let i = 0; i < P_MAX; i++) pPos[i * 3] = 9999;
  }
  resetParticles();

  function spawnParticle(x, y, vx, vy, life, tint, grav = 0) {
    const i = pNext;
    pGrav[i] = grav;
    pNext = (pNext + 1) % P_MAX;
    pPos[i * 3] = x;
    pPos[i * 3 + 1] = y;
    pPos[i * 3 + 2] = zAt();
    pVel[i * 2] = vx;
    pVel[i * 2 + 1] = vy;
    pAge[i] = 0;
    pLife[i] = life;
    pTint[i] = tint;
    pSpark[i] = Math.random() < (grav > 0 ? 0.06 : 0.1) ? 1 : 0; // 動く粒のちらつきを避けるため、湧いた時に決める
  }
  function emitTail(s, speed, dt) {
    const count = Math.min(200, Math.floor(1 + speed * dt * P_RATE + Math.random())); // 止まっていても少しこぼれる。速いほど多い
    const sp = speed || 1,
      nx = -s.vel.y / sp,
      ny = s.vel.x / sp;
    const spread = HEAD_R + Math.min(1, speed / FAST) * 0.9;
    for (let j = 0; j < count; j++) {
      const side = (Math.random() - 0.5) * spread; // 進行方向の左右へ広がる
      spawnParticle(
        s.pos.x + (Math.random() - 0.5) * HEAD_R * 1.6,
        s.pos.y + (Math.random() - 0.5) * HEAD_R * 1.6,
        s.vel.x * 0.06 + nx * side + (Math.random() - 0.5) * 0.2,
        s.vel.y * 0.06 + ny * side + (Math.random() - 0.5) * 0.2,
        0.8 + Math.random() * 1.8,
        Math.random() < 0.3 ? s.glow : null
      );
    }
  }
  // --- 速い draw のエフェクト(床への衝撃と同じ質感: 飛んで、遅くなった粒は煙の渦に溶けていく) ---
  const crowdK = () => Math.max(0.3, 1 / (1 + active.size * 0.05)); // 人が多いほど、1 人あたりの量を減らす
  // ぶぉっ: 玉のふちの左右から、後ろ・外へ流れる粒(V 字の航跡)。速いほど多く、長く伸びる
  function emitWake(s, dt) {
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
      spawnParticle(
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
  function emitRim(s, dt, now) {
    const pts = s.pts,
      pace = clamp01(s.speed / RIM_FULL);
    if (s.speed < 0.4 || pts.length < 3) return;
    let first = pts.length - 1;
    while (first > 1 && now * 0.001 - pts[first - 1].t < RIM_BACK) first--;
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
      spawnParticle(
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
  // ギュイン: はじいた瞬間、後ろへ開く円錐状に粒が噴き出し、背景の流体とまわりの煙が左右へ割れ、画面がわずかに揺れる
  function strike(s, acc, now) {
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
      spawnParticle(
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
    wakePush(s, now, 3);
    cam.ev += 0.7 * acc * crowdK(); // 画面がわずかに揺れる
    soundTick(s.pos.y / WORLD_H + 0.5);
  }
  // 速い玉の前と横の煙を、進む向きに垂直へ押し出す(軌跡の両側の煙がぐっと割れて広がる)
  function wakePush(s, now, boost = 1) {
    const fastK = clamp01((s.speed - PUSH_MIN) / (FAST - PUSH_MIN));
    if (fastK <= 0.03 && boost <= 1) return;
    if (!gridBuilt) buildGrid();
    const sp = s.speed || 1,
      hx = s.vel.x / sp,
      hy = s.vel.y / sp,
      nx = -hy,
      ny = hx;
    const Rw = AVOID_R * s.size * PUSH_R * (boost > 1 ? 1.25 : 1),
      amp = Math.max(fastK, boost > 1 ? 0.6 : 0) * boost;
    const cx0 = Math.max(0, Math.floor((s.pos.x - Rw + worldW / 2) / GRID) + 1),
      cx1 = Math.min(gridW - 1, Math.floor((s.pos.x + Rw + worldW / 2) / GRID) + 1),
      cy0 = Math.max(0, Math.floor((s.pos.y - Rw + WORLD_H / 2) / GRID) + 1),
      cy1 = Math.min(gridH - 1, Math.floor((s.pos.y + Rw + WORLD_H / 2) / GRID) + 1);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * gridW + cx;
        for (let j = gridStart[c]; j < gridStart[c + 1]; j++) {
          const r = resRecs[gridItems[j]];
          if (!r || r.dead || now - r.born < AVOID_GRACE) continue; // 自分の煙が湧いた直後は押さない
          const dx = r.x - s.pos.x,
            dy = r.y - s.pos.y,
            along = dx * hx + dy * hy,
            across = dx * nx + dy * ny,
            ac = Math.abs(across);
          if (ac > Rw || along < -Rw * 0.4 || along > Rw * 1.1) continue;
          const f = 1 - ac / Rw,
            kick = f * f * amp * (0.5 + Math.random() * 0.8),
            sg = across >= 0 ? 1 : -1;
          r.vx += (nx * sg * 1.1 + hx * 0.5) * kick;
          r.vy += (ny * sg * 1.1 + hy * 0.5) * kick;
          r.wake = now;
          if (!r.moving) {
            r.moving = true;
            settling.push(r);
          }
        }
      }
    }
  }
  // 床に落ちた: 玉の粒が冠のように外へ・上へ飛び散り、遅くなった粒は煙と同じ渦に乗って流れる。煙が床を這い、
  // 少し遅れてふんわり立ちのぼる。床は波打ち、床の近くの煙は外へ押し出され、カメラが寄る。
  // k = 1 は落下。0.2 前後は、指で床へ押し付けたときの小さなしぶき
  const plumes = []; // 遅れて立ちのぼる煙: { x, w, until, from, n, tint, sourceId }
  const bursts = []; // 背景の流体へ渡す、一瞬の衝撃: { x, age, s }
  function splash(s, impact, k) {
    const R = AVOID_R * s.size * 0.96,
      imp = Math.min(1, impact / 40),
      big = 0.6 + 0.4 * s.size, // 大きい玉(床に近い)ほど、しぶきも多く、勢いよく
      now = performance.now();
    const n = Math.floor(SPLASH_N * k * (0.35 + 0.65 * imp) * big),
      base = (4.0 + impact * 0.28) * big;
    for (let j = 0; j < n; j++) {
      const side = Math.random() < 0.5 ? -1 : 1,
        e = Math.pow(Math.random(), 1.4) * 1.3, // 床からの仰角(低く広がる粒が多く、高く跳ねる粒が少し)
        v = base * (0.2 + Math.random() * 0.9);
      spawnParticle(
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
      addResidue(
        s.pos.x + (Math.random() - 0.5) * R * 2,
        FLOOR_Y + 0.02 + Math.random() * 0.25,
        side * (1 + Math.random() * Math.random() * 5) * (0.6 + imp),
        Math.random() * 0.6,
        now,
        s.sourceId,
        s.tint,
        0.08
      );
    }
    // 冠: 上へ・外へ飛んで、渦に乗って巻き上がる煙(ふつうの煙と同じ質感なので、他の表現と溶け合う)
    const c = Math.floor(SPLASH_CROWN * k * (0.35 + 0.65 * imp) * big);
    for (let j = 0; j < c; j++) {
      const side = Math.random() < 0.5 ? -1 : 1,
        e = 0.25 + Math.random() * 1.15,
        v = (1.5 + Math.random() * 3.8) * (0.55 + imp * 0.6) * big;
      addResidue(
        s.pos.x + side * R * 0.9 * Math.random(),
        FLOOR_Y + 0.03 + Math.random() * 0.2,
        side * Math.cos(e) * v,
        Math.sin(e) * v,
        now,
        s.sourceId,
        s.tint,
        0.3 + Math.random() * 0.7
      );
    }
    // あとから立ちのぼる煙
    if (k >= 0.6) {
      plumes.push({
        x: s.pos.x,
        w: R,
        from: now + PLUME_DELAY * 1000,
        until: now + (PLUME_DELAY + PLUME_TIME) * 1000,
        n: Math.floor(SPLASH_PLUME * (0.35 + 0.65 * imp) * big),
        tint: s.tint,
        sourceId: s.sourceId,
        done: 0,
      });
    }
    if (floorRef) floorRef.ripple(s.pos.x, (0.45 + 0.7 * imp) * Math.min(1, k + 0.3));
    shockResidue(s.pos.x, (0.4 + 0.9 * imp) * k, now);
    if (k >= 0.6) {
      bursts.push({ x: s.pos.x, tone: s.tone, age: 0, s: 0.5 + imp });
      focusImpact(s.pos.x, imp);
    }
    cam.ev += 1.6 * imp * k; // 画面がどんと一度だけ揺れる
    if (k >= 0.6) soundThud(imp);
    else soundTick(0);
  }
  // 遅れて立ちのぼる煙を、時間に合わせて少しずつ出す
  function updatePlumes(now) {
    for (let i = plumes.length - 1; i >= 0; i--) {
      const p = plumes[i];
      if (now < p.from) continue;
      const k = clamp01((now - p.from) / (p.until - p.from)),
        want = Math.floor(p.n * (1 - (1 - k) * (1 - k))); // はじめに多く、だんだん少なく
      for (; p.done < want; p.done++) {
        const a = Math.random() * Math.PI,
          rr = p.w * Math.sqrt(Math.random()) * (Math.random() < 0.5 ? -1 : 1);
        addResidue(
          p.x + rr,
          FLOOR_Y + 0.05 + Math.random() * 0.3,
          Math.cos(a) * 0.5,
          0.5 + Math.random() * 1.2,
          now,
          p.sourceId,
          p.tint,
          0.9 + Math.random() * 0.6
        );
      }
      if (k >= 1) plumes.splice(i, 1);
    }
  }
  // 衝撃波: 床の近くの煙を、落ちた所から外へ押し出す(止まっていた煙も目を覚まして、また漂う)
  function shockResidue(x, strength, now) {
    buildGrid();
    const cx0 = Math.max(0, Math.floor((x - SHOCK_R + worldW / 2) / GRID) + 1),
      cx1 = Math.min(gridW - 1, Math.floor((x + SHOCK_R + worldW / 2) / GRID) + 1);
    const cy0 = Math.max(0, Math.floor((FLOOR_Y + WORLD_H / 2) / GRID)),
      cy1 = Math.min(gridH - 1, Math.floor((FLOOR_Y + SHOCK_R + WORLD_H / 2) / GRID) + 1);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * gridW + cx;
        for (let j = gridStart[c]; j < gridStart[c + 1]; j++) {
          const r = resRecs[gridItems[j]];
          if (!r || r.dead) continue;
          const dx = r.x - x,
            dy = r.y - FLOOR_Y,
            d = Math.hypot(dx, dy * 1.4);
          if (d >= SHOCK_R) continue;
          const f = 1 - d / SHOCK_R,
            kick = f * f * strength * (2.6 + Math.random() * 2);
          r.vx += (dx >= 0 ? 1 : -1) * kick;
          r.vy += kick * (0.25 + Math.random() * 0.45);
          r.wake = now;
          if (!r.moving) {
            r.moving = true;
            settling.push(r);
          }
        }
      }
    }
  }
  function updateParticles(dt, t) {
    const drag = Math.exp(-1.6 * dt),
      dragAir = Math.exp(-SPLASH_DRAG * dt),
      slide = Math.exp(-2.5 * dt);
    for (let i = 0; i < P_MAX; i++) {
      if (pAge[i] >= pLife[i]) continue;
      pAge[i] += dt;
      const g = pGrav[i];
      if (g > 0) {
        // しぶき: 最初は重力で飛ぶ。遅くなるほど重力が抜け、煙と同じ渦の流れ・浮力に乗り移る(硬い火花が、煙へほどけていく)
        const spd0 = Math.hypot(pVel[i * 2], pVel[i * 2 + 1]);
        const fl = 1 - smooth(clamp01((spd0 - 0.5) / 2.6)); // 0 = まだ速い, 1 = 遅くなった
        curl(pPos[i * 3] * 0.8, pPos[i * 3 + 1] * 0.8, t * 0.25, flow);
        pVel[i * 2] = pVel[i * 2] * dragAir + flow.x * SMOKE_FLOW * fl * 1.8 * dt;
        pVel[i * 2 + 1] =
          pVel[i * 2 + 1] * dragAir + (flow.y * SMOKE_FLOW * 1.8 + 0.5) * fl * dt - GRAV_P * g * (1 - 0.88 * fl) * dt;
      } else {
        pVel[i * 2] = pVel[i * 2] * drag + WIND_X * dt;
        pVel[i * 2 + 1] = pVel[i * 2 + 1] * drag + WIND_Y * dt;
      }
      pPos[i * 3] += pVel[i * 2] * dt;
      pPos[i * 3 + 1] += pVel[i * 2 + 1] * dt;
      if (pPos[i * 3 + 1] < FLOOR_Y) {
        // 床: しぶきは弱くはね返って、床の上を横へ滑る。ふつうの塵は床の上にとどまる
        pPos[i * 3 + 1] = FLOOR_Y;
        if (g > 0) {
          pVel[i * 2 + 1] = pVel[i * 2 + 1] < -0.7 ? -pVel[i * 2 + 1] * BOUNCE : 0;
          pVel[i * 2] *= slide;
        } else if (pVel[i * 2 + 1] < 0) pVel[i * 2 + 1] = 0;
      }
      pPos[i * 3 + 2] = zAt();
      const life = Math.max(0, 1 - pAge[i] / pLife[i]);
      const spd = Math.min(1, Math.hypot(pVel[i * 2], pVel[i * 2 + 1]) / P_FAST_SPEED);
      const hot = P_SLOW_LIGHT + (P_FAST_LIGHT - P_SLOW_LIGHT) * spd; // 速い粒ほど白く強く(1 を超えた分だけブルームで光る)
      const fadeK = g > 0 ? life * life * (3 - 2 * life) : life * life; // しぶきは、なめらかに消える
      tmpB
        .copy(pTint[i] ?? WHITE)
        .multiplyScalar(fadeK * 0.85 * hot * lightAt(pPos[i * 3 + 1]) * (g > 0 ? SPLASH_GAIN : 1)); // 加算合成なので、暗くするほど消える
      pCol[i * 3] = tmpB.r;
      pCol[i * 3 + 1] = tmpB.g;
      pCol[i * 3 + 2] = tmpB.b;
      if (life === 0) pPos[i * 3] = 9999;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.aSpark.needsUpdate = true;
    pGeo.attributes.color.needsUpdate = true;
  }

  // --- 4. 煙の跡(参考: TouchDesigner の流体の映像) ---
  // 通った道から細かい粒が煙のように湧き、渦(カールノイズの流れ)に乗って広がってから止まり、そのまま残る。
  // 加算合成なので、粒が重なった濃い所ほど明るく、雲のような立体感が出る。大胆な太さはこの煙の広がりで出す
  const RES_MAX = 200000; // 上限(超えたら古い順に上書き)
  // 寿命: しばらく残ったあと、ふわっと薄れて消える(重くならないように、消えた粒は処理からも外す)。?life=秒 で試せる
  const LIFE_Q = Number(new URLSearchParams(location.search).get('life')) || 0;
  const RES_FADE_START = LIFE_Q || 1.2; // この秒数まで、同じ光り方で光り続ける(線と同じ)
  const RES_LIFE = RES_FADE_START + 0.6; // そこから 1 粒ごとに、この秒数でフワッと消える
  const RES_SPREAD = 1.0; // 粒ごとの寿命のずれ(秒)。雲が一斉に消えず、ばらばらに消えていく
  const RES_HEAT = 400; // 湧いた直後だけ明るく、この時間(ms)で一定の光り方になる
  const RES_HOLD = 0.3; // 光り続けるときの明るさ(最小。ここに 0.3 までのばらつきが足される)
  const RES_SETTLE = 4000; // 湧いてから止まって落ち着くまで(ms)
  const SMOKE_PER_UNIT = 260; // 1 進むごとに湧く粒の数(多いほど濃い煙)
  // 軌跡のメリハリ: 長く止まった所には粒の集まりが残り、速く動いた所には細い糸が残る。その間はふくらんだ煙
  const DWELL_SPEED = 3; // この速さ(ワールド単位/秒)より遅ければ「止まっている」
  const DWELL_RATE = 420; // 止まっている間、まわりに置く粒の数(1 秒あたり、最大)
  const CLOUD_N = 1800; // 離したときに残す粒の数(長く止まったときの最大)
  const THIN_SPREAD = 0.16; // いちばん速いときの、煙が湧く幅(ふつうに対する倍率)
  const BEAD_AMOUNT = 0.45; // 軌跡の太さ・濃さの、場所によるむら(ふくらみとくびれ)
  const hash1 = (n) => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const vnoise = (x) => {
    const i = Math.floor(x),
      f = x - i,
      u = f * f * (3 - 2 * f);
    return hash1(i) * (1 - u) + hash1(i + 1) * u;
  };
  const SMOKE_SPREAD = 0.54; // 煙が湧く幅(半分)。ゆっくり描くほど広い
  const SMOKE_FLOW = 1.1; // 渦の強さ(大きいほど大きく渦を巻いて広がる)
  const BUOY = 1.2; // 煙の浮力(粒ごとの buoy を掛ける)
  const rGeo = new THREE.BufferGeometry();
  const rPos = new Float32Array(RES_MAX * 3),
    rCol = new Float32Array(RES_MAX * 3);
  rGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
  rGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  rGeo.setDrawRange(0, 0);
  // 奥行き: 粒ごとに「手前 / 奥」の値(-1..1)を持たせ、シェーダーで 3 つに効かせる
  //  1. 大きさ: 手前の粒は大きく、奥の粒は小さい   2. 明るさ: 手前は明るく、奥は暗い
  //  3. 視差: 視点をゆっくり揺らすと、手前の粒ほど大きく動く(奥行きがいちばん伝わる)
  const rDepth = new Float32Array(RES_MAX);
  for (let i = 0; i < RES_MAX; i++) rDepth[i] = (Math.random() + Math.random() - 1) * 1.15; // 中央(= 球の面)に多く、両端は少なめ
  rGeo.setAttribute('aDepth', new THREE.BufferAttribute(rDepth, 1));
  // 奥へ沈む: 粒ごとに湧いた時刻(秒)を持たせ、シェーダーで「経った時間 → 小さく暗く」にする(CPU は毎フレーム触らない)
  const rBorn = new Float32Array(RES_MAX);
  rGeo.setAttribute('aBorn', new THREE.BufferAttribute(rBorn, 1));
  const resUniforms = { uPar: { value: new THREE.Vector2() }, uClock: { value: 0 } };
  // 細かい粒を密に: 同じ位置バッファを 3 回描き、2 回目以降は粒ごとに少しずらす(JS の計算と転送は増やさない)
  const RES_COPIES = 6;
  const resMats = [];
  for (let c = 0; c < RES_COPIES; c++) {
    const m = new THREE.PointsMaterial({
      size: 0.5 * PR,
      sizeAttenuation: false,
      vertexColors: true,
      map: dotTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uPar = resUniforms.uPar;
      sh.uniforms.uClock = resUniforms.uClock;
      sh.uniforms.uCopy = { value: c };
      sh.uniforms.uLights = lightU.uLights;
      sh.uniforms.uLightN = lightU.uLightN;
      sh.vertexShader = sh.vertexShader
        .replace(
          'uniform float size;',
          'uniform float size;\nattribute float aDepth;\nattribute float aBorn;\nuniform float uClock;\nuniform vec2 uPar;\nuniform float uCopy;\n' +
            LIGHT_DECL
        )
        .replace(
          '#include <color_vertex>',
          `#include <color_vertex>
\tfloat sink = clamp((uClock - aBorn) / ${RECEDE.toFixed(1)}, 0.0, 1.0);
\tsink = sink * sink * (3.0 - 2.0 * sink);
\tvColor.rgb *= (1.0 + aDepth * 0.45) * 1.3 * mix(1.0, ${SINK_LIGHT.toFixed(3)}, sink);
\tfloat rfade = smoothstep(${RES_FADE_START.toFixed(2)}, ${RES_LIFE.toFixed(2)}, uClock - aBorn);\n\tvColor.rgb *= 1.0 - rfade;`
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n\ttransformed.xy += aDepth * uPar;\n\ttransformed.xy += (fract(sin(vec2(aDepth * 91.7 + uCopy * 13.1, aDepth * 57.3 + uCopy * 7.7)) * 43758.5453) - 0.5) * 0.12 * step(0.5, uCopy);' +
            LIGHT_APPLY
        )
        .replace(
          'gl_PointSize = size;',
          `float sp = (1.0 - step(0.5, uCopy)) * step(0.9, fract(aDepth * 137.0));\n\tfloat ps = size * (1.0 + aDepth * 0.5) * (1.0 + 1.2 * sp) * mix(1.0, ${SINK_SIZE.toFixed(3)}, sink) * (1.0 + 0.5 * rfade);\n\tgl_PointSize = max(ps, 1.0);\n\tvColor.rgb *= min(1.0, ps * ps) * mix(1.0, 0.3, sp);`
        );
    };
    resMats.push(m);
    const pts = new THREE.Points(rGeo, m);
    pts.name = 'residue';
    pts.frustumCulled = false;
    pts.position.z = 0;
    scene.add(pts);
  }
  const resRecs = []; // 番号 i の粒(端末ごとに消すため記録する)
  let settling = []; // まだ動いている途中の粒
  let resNext = 0,
    resAll = false,
    expireAt = 0;
  // 書き換えた粒を 1024 個ずつの塊で記録し、変わった塊だけ GPU に送る(押しのけられた粒は番号がばらばらなので)
  const CHUNK_BITS = 10;
  const dirtyChunks = new Uint8Array((RES_MAX >> CHUNK_BITS) + 1);
  let anyDirty = false;

  function writeResidue(i, r, k) {
    // k: 0 = 湧いた直後(明るい) → 1 = 落ち着いた
    rPos[i * 3] = r.x;
    rPos[i * 3 + 1] = r.y;
    rPos[i * 3 + 2] = zAt();
    rBorn[i] = r.born * 0.001 + (r.shift || 0);
    const kc = Math.min(1, (k * RES_SETTLE) / RES_HEAT); // 色はすぐ一定になる(ゆっくり暗くならない)
    if (r.glow) tmpA.copy(r.glow.hot).lerp(r.glow.rest, smooth(kc));
    else tmpA.copy(r.tint).lerp(tmpB.setScalar(r.base), smooth(kc));
    const light = lightAt(r.y);
    rCol[i * 3] = tmpA.r * light;
    rCol[i * 3 + 1] = tmpA.g * light;
    rCol[i * 3 + 2] = tmpA.b * light;
    dirtyChunks[i >> CHUNK_BITS] = 1;
    anyDirty = true;
  }
  // 渦の流れ。なめらかな「流れ関数」psi の回転(カール)なので、粒はぶつからずに渦を巻く
  function curl(x, y, t, out) {
    const a = 0.9,
      b = 1.7,
      c = 0.55;
    // psi = sin(a x + t) cos(a y - 0.7t) + 0.5 sin(b(x + y) + 1.3t) + 0.8 cos(c x - 0.4t) sin(c y + 0.5t)
    const dPdx =
      a * Math.cos(a * x + t) * Math.cos(a * y - 0.7 * t) +
      0.5 * b * Math.cos(b * (x + y) + 1.3 * t) -
      0.8 * c * Math.sin(c * x - 0.4 * t) * Math.sin(c * y + 0.5 * t);
    const dPdy =
      -a * Math.sin(a * x + t) * Math.sin(a * y - 0.7 * t) +
      0.5 * b * Math.cos(b * (x + y) + 1.3 * t) +
      0.8 * c * Math.cos(c * x - 0.4 * t) * Math.cos(c * y + 0.5 * t);
    out.x = dPdy;
    out.y = -dPdx;
  }
  const flow = { x: 0, y: 0 };

  function addResidue(x, y, vx, vy, now, sourceId, tint, buoy = 0.25, bright = 1, lifeShift = 0) {
    y = Math.max(y, FLOOR_Y + 0.02); // 床より下には湧かない
    const r = {
      sourceId,
      i: resNext,
      born: now,
      wake: now,
      moving: true,
      x,
      y,
      vx,
      vy,
      tint,
      dead: false,
      shift: lifeShift + Math.random() * RES_SPREAD, // 粒ごとに寿命をずらす(最後に一斉に消えないように)
      buoy, // 浮力: 上へ動いて出した煙ほど、もくもくと立ち上る
      glow: Math.random() < 0.06 ? glows.get(sourceId) : null, // 一部の粒は、その人の色に光る
      base: (RES_HOLD + Math.random() * 0.3) * bright,
    };
    const replaced = resRecs[r.i];
    if (replaced) replaced.dead = true; // まだ動いていても、上書きされたら止める
    resRecs[r.i] = r;
    resNext = (resNext + 1) % RES_MAX;
    settling.push(r);
    writeResidue(r.i, r, 0);
    rGeo.setDrawRange(0, resRecs.length);
  }
  // 筆跡に沿って煙を湧かせる。(x0, y0) → (x1, y1) の間に n 個
  function spawnSmoke(s, x0, y0, x1, y1, n, slow, now, c1 = 0) {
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
    const tint = WHITE.clone().lerp(s.color, 0.3);
    const cnt = Math.round(n * (0.6 + 0.8 * bead));
    for (let j = 0; j < cnt; j++) {
      const k = Math.random();
      const side = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; // 中心ほど密に(-1..1)
      const out = side * (0.3 + Math.random() * 0.9) * (1 - 0.75 * thin); // 筆跡から外へ広がる速さ(糸は広がらない)
      addResidue(
        x0 + dx * k + nx * side * spread,
        y0 + dy * k + ny * side * spread,
        nx * out + s.vel.x * 0.04 + (Math.random() - 0.5) * 0.3 * (1 - 0.6 * thin),
        ny * out + s.vel.y * 0.04 + (Math.random() - 0.5) * 0.3 * (1 - 0.6 * thin),
        now,
        s.sourceId,
        tint,
        buoy
      );
    }
  }
  // 止まっている間、先端のまわりに粒を置いていく。中心が濃く、外ほどまばら(輪や球の形にはしない)
  function emitRest(s, dt, now) {
    const k = smooth(clamp01((s.dwell - 0.25) / 1.5)),
      n = Math.floor(dt * DWELL_RATE * k * s.dwellK * s.dwellK + Math.random()); // 広いほど、粒も多く
    for (let j = 0; j < n; j++) scatter(s, now, 0.12, 0.9 + 0.8 * Math.random());
  }
  // 離したとき、長く止まっていたなら、粒の集まりを残す。はじめ明るく、灰色に落ち着き、渦にゆっくり崩される
  function depositCloud(s) {
    const k = smooth(clamp01((s.dwell - 0.3) / 2.2));
    if (k < 0.05) return;
    const n = Math.floor(CLOUD_N * k * s.dwellK * s.dwellK),
      now = performance.now();
    for (let j = 0; j < n; j++) scatter(s, now, 0.08, 1.0 + 0.9 * Math.random());
  }
  function scatter(s, now, buoy, bright) {
    const a = Math.random() * Math.PI * 2,
      far = Math.random() * (0.35 + 0.65 * vnoise(a * 1.6 + s.seed + now * 0.0007)), // 向きによって、遠くまで散る所と散らない所がある
      r = AVOID_R * s.size * s.trailK * 1.5 * far,
      o = 0.15 + Math.random() * 0.7;
    addResidue(s.pos.x + Math.cos(a) * r, s.pos.y + Math.sin(a) * r, Math.cos(a) * o, Math.sin(a) * o, now, s.sourceId, s.tint, buoy, bright);
  }
  function updateResidue(now, dt, t) {
    resUniforms.uClock.value = now * 0.001;
    // 視点の揺れ(ゆっくり円を描く)。手前の粒ほど大きくずれて見える
    resUniforms.uPar.value.set(Math.sin(t * 0.37) * 0.32, Math.cos(t * 0.29) * 0.18);
    const drag = Math.exp(-1.3 * dt);
    let w = 0;
    for (let i = 0; i < settling.length; i++) {
      const r = settling[i];
      if (r.dead) {
        r.moving = false;
        continue;
      }
      const k = Math.min(1, (now - r.born) / RES_SETTLE); // 色: 湧いた直後は明るく、落ち着いていく
      const move = 1 - Math.min(1, (now - r.wake) / RES_SETTLE); // 動き: 時間とともに弱まり、止まって残る
      curl(r.x * 0.8, r.y * 0.8, t * 0.25, flow);
      r.vx = r.vx * drag + flow.x * SMOKE_FLOW * move * dt;
      r.vy = r.vy * drag + (flow.y * SMOKE_FLOW + r.buoy * BUOY) * move * dt;
      r.x += r.vx * move * dt;
      r.y += r.vy * move * dt;
      if (r.y < FLOOR_Y + 0.02) {
        // 床より下へは行かない(床の上を横へ流れる)
        r.y = FLOOR_Y + 0.02;
        if (r.vy < 0) r.vy = 0;
      }
      writeResidue(r.i, r, k);
      if (move > 0 || k < 1) settling[w++] = r;
      else r.moving = false;
    }
    settling.length = w;
    // 寿命が来た粒は、画面の外へ出して処理から外す。毎フレーム一部ずつ調べる(全部を毎回は調べない)
    {
      const n = resRecs.length,
        lifeMs = RES_LIFE * 1000;
      for (let k = Math.min(n, 3000); k > 0; k--) {
        expireAt = (expireAt + 1) % n;
        const r = resRecs[expireAt];
        if (!r || r.gone || now - r.born < lifeMs + (r.shift || 0) * 1000) continue;
        r.dead = r.gone = true;
        r.moving = false;
        r.x = 9999;
        writeResidue(r.i, r, 1);
      }
    }
    if (!anyDirty && !resAll) return;
    for (const attr of [rGeo.attributes.position, rGeo.attributes.color, rGeo.attributes.aBorn]) {
      attr.clearUpdateRanges();
      if (!resAll) {
        for (let c = 0; c < dirtyChunks.length; c++) {
          if (!dirtyChunks[c]) continue;
          let e = c;
          while (e + 1 < dirtyChunks.length && dirtyChunks[e + 1]) e++; // 続いている塊はまとめて送る
          attr.addUpdateRange((c << CHUNK_BITS) * attr.itemSize, ((e - c + 1) << CHUNK_BITS) * attr.itemSize);
          c = e;
        }
      }
      attr.needsUpdate = true;
    }
    dirtyChunks.fill(0);
    anyDirty = false;
    resAll = false;
  }

  // --- 煙をよける ---
  // 彗星の頭のまわり AVOID_R の中にある粒(自分のも他の人のも)を、中心ほど強く、やわらかく外へ押す(丸い穴や輪にならないように)。
  // 押された粒は頭の動きに少し引きずられて流れ、また止まって残る。みんなの跡をみんなで彫り直す
  const AVOID_PUSH = 16; // 押す強さ(ワールド単位/秒²)
  const AVOID_DRAG = 2.2; // 頭の動きに引きずられる強さ
  const AVOID_GRACE = 600; // 湧いてからこの時間(ms)は押さない(自分の煙が湧いた瞬間に飛ばないように)
  const GRID = 0.6; // 近くの粒をすばやく探すためのマス目の大きさ
  let gridW = 0,
    gridH = 0,
    gridStart = new Int32Array(1),
    gridItems = new Int32Array(RES_MAX),
    gridCell = new Int32Array(RES_MAX);
  let gridBuilt = false;
  function buildGrid() {
    const n = resRecs.length;
    gridW = Math.ceil(worldW / GRID) + 2;
    gridH = Math.ceil(WORLD_H / GRID) + 2;
    const cells = gridW * gridH;
    if (gridStart.length < cells + 1) gridStart = new Int32Array(cells + 1);
    gridStart.fill(0, 0, cells + 1);
    for (let i = 0; i < n; i++) {
      const rr = resRecs[i];
      if (!rr || rr.dead) {
        gridCell[i] = -1; // 消えた粒は、マス目に入れない
        continue;
      }
      const cx = Math.min(gridW - 1, Math.max(0, Math.floor((rPos[i * 3] + worldW / 2) / GRID) + 1));
      const cy = Math.min(gridH - 1, Math.max(0, Math.floor((rPos[i * 3 + 1] + WORLD_H / 2) / GRID) + 1));
      const c = cy * gridW + cx;
      gridCell[i] = c;
      gridStart[c + 1]++;
    }
    for (let c = 0; c < cells; c++) gridStart[c + 1] += gridStart[c];
    const fill = gridStart.slice(0, cells);
    for (let i = 0; i < n; i++) if (gridCell[i] >= 0) gridItems[fill[gridCell[i]]++] = i;
    gridBuilt = true;
  }
  function avoidHead(s, now, dt) {
    if (!gridBuilt) buildGrid();
    let pushed = 0;
    const moving = Math.min(1, s.speed / 8); // 音は、動いて煙をかき分けているときだけ
    const hx = s.pos.x,
      hy = s.pos.y,
      R = AVOID_R * s.size * s.trailK,
      R2 = R * R;
    const cx0 = Math.max(0, Math.floor((hx - R + worldW / 2) / GRID) + 1),
      cx1 = Math.min(gridW - 1, Math.floor((hx + R + worldW / 2) / GRID) + 1);
    const cy0 = Math.max(0, Math.floor((hy - R + WORLD_H / 2) / GRID) + 1),
      cy1 = Math.min(gridH - 1, Math.floor((hy + R + WORLD_H / 2) / GRID) + 1);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * gridW + cx;
        for (let j = gridStart[c]; j < gridStart[c + 1]; j++) {
          const r = resRecs[gridItems[j]];
          if (!r || r.dead || now - r.born < AVOID_GRACE) continue;
          const dx = r.x - hx,
            dy = r.y - hy,
            d2 = dx * dx + dy * dy;
          if (d2 >= R2) continue;
          const d = Math.sqrt(d2) || 1e-4,
            ux = dx / d,
            uy = dy / d;
          const near = 1 - d / R,
            push = near * near * AVOID_PUSH * dt * (0.4 + 1.2 * Math.random()), // 粒ごとにばらばら
            pull = near * AVOID_DRAG * dt,
            sideways = push * (Math.random() - 0.5);
          r.vx += ux * push - uy * sideways + (s.vel.x * 0.35 - r.vx) * pull;
          r.vy += uy * push + ux * sideways + (s.vel.y * 0.35 - r.vy) * pull;
          r.wake = now; // 渦にしっかり乗って流れてから止まる
          if (!r.moving) {
            r.moving = true;
            settling.push(r);
          }
          pushed += near * moving;
        }
      }
    }
    return pushed; // 押した粒の量(ザラザラ音の大きさに使う)
  }

  // 尾の描画で使う作業用の変数
  const m4 = new THREE.Matrix4(),
    q4 = new THREE.Quaternion(),
    sc = new THREE.Vector3(),
    ps = new THREE.Vector3();

  // --- 背景の流体(全員で共有する。GPU で 15 万粒。彗星が近くを通ると巻き込まれ、光る) ---
  const field = createFluidField({ renderer, PR, dotTex, worldW, idle: new URLSearchParams(location.search).get('shake') === '0' ? 1 : 0 });
  scene.add(field.points);
  // 航跡: 彗星の頭と歌う口から流れ出す、その人の色の流体(いま動いている部分)
  const wake = createWake({ renderer, PR, dotTex });
  scene.add(wake.points);
  // 床と水面(下へ放った玉が落ちて当たる所。波紋が広がる)
  const floor = createFloor({ worldW });
  scene.add(floor.mesh);
  floorRef = floor;
  // 声: 声が生み出す、粒のほとばしり。?voice=0 で消せる
  if (new URLSearchParams(location.search).get('voice') !== '0') {
    voiceBurst = createVoiceBurst({ worldW });
    scene.add(voiceBurst.group);
  }
  // 振り: 画面いっぱいの粒の大地が、振ると隆起する。?shake=0 で消せる
  if (new URLSearchParams(location.search).get('shake') !== '0') {
    shakeField = createShakeField({ worldW, renderer });
    scene.add(shakeField.group);
  }

  // ある端末の線・塵の跡・欠片だけを消す。残りは詰め直す
  function clearDrawing(sourceId) {
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokes[i].sourceId !== sourceId) continue;
      removeStroke(strokes[i]);
      strokes.splice(i, 1);
    }
    active.delete(sourceId);

    const now = performance.now();
    const keptRes = resRecs.filter((r) => r.sourceId !== sourceId);
    settling = settling.filter((r) => r.sourceId !== sourceId && !r.dead);
    resRecs.length = 0;
    keptRes.forEach((r, i) => {
      r.i = i;
      resRecs[i] = r;
      writeResidue(i, r, Math.min(1, (now - r.born) / RES_SETTLE));
    });
    resNext = resRecs.length % RES_MAX;
    rGeo.setDrawRange(0, resRecs.length);
    resAll = true; // 詰め直したので全部送る

    if (!strokes.length) {
      field.reset(worldW);
      wake.reset();
      resetParticles();
      floor.clear();
    } // 誰の線も残っていなければ、星と粒も元に戻す
  }

  // ---------- Sound (Tone.js) ----------
  // ブラウザは操作があるまで音を出せないので、最初のクリックで開始する
  // 描く音(彗星): 音程のある音は使わず、効果音・打楽器として鳴らす
  //   描いている間: 空気を切る「シュー」(ノイズ)。速いほど大きく高い。画面の左右の位置で音も左右に動く
  //   ブォッ      : 低い空気のかたまり(ノイズ)。速いほど大きく、明るく
  //   シュワッ    : 高い帯域のノイズ。速いときだけ弾ける
  //   破片が飛ぶ  : 短い「ツッ」(やわらかいノイズの打音)
  //   煙を押しのける: やわらかい空気の音。押しのけた粒が多いほど大きい
  let audio = null; // 開始前は null。null の間は音を鳴らさない
  let lastTickSound = 0;

  async function startAudio() {
    if (audio) return;
    await Tone.start();
    const limiter = new Tone.Limiter(-3).toDestination();
    // シュー: ピンクノイズ → 帯域フィルター → 左右 → 音量
    const whooshGain = new Tone.Gain(0).connect(limiter);
    const whooshPan = new Tone.Panner(0).connect(whooshGain);
    const whooshFilter = new Tone.Filter({
      type: 'bandpass',
      frequency: 400,
      Q: 1.4,
    }).connect(whooshPan);
    new Tone.Noise('pink').connect(whooshFilter).start();

    // ブォッ: 低めのノイズを帯域フィルターで切り出す(音程なし)
    const gwoonGain = new Tone.Gain(0).connect(limiter);
    const gwoonPan = new Tone.Panner(0).connect(gwoonGain);
    const gwoonFilter = new Tone.Filter({ type: 'bandpass', frequency: 200, Q: 1.2 }).connect(gwoonPan);
    new Tone.Noise('brown').connect(gwoonFilter).start();
    // 打音: 破片の「ツッ」
    const tickFilter = new Tone.Filter({ type: 'bandpass', frequency: 3000, Q: 0.8 }).connect(limiter);
    const tick = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.002, decay: 0.06, sustain: 0 },
    }).connect(tickFilter);
    tick.volume.value = -20;
    // シュワッ: 高い帯域だけのノイズ。速いときだけ明るく弾ける
    const fizzGain = new Tone.Gain(0).connect(gwoonPan);
    const fizzFilter = new Tone.Filter({ type: 'highpass', frequency: 5000, Q: 0.7 }).connect(fizzGain);
    new Tone.Noise('white').connect(fizzFilter).start();

    // 煙を押しのける音: やわらかいピンクノイズ(高い音は削る)
    const grainGain = new Tone.Gain(0).connect(limiter);
    const grainFilter = new Tone.Filter({
      type: 'lowpass',
      frequency: 1500,
      Q: 0.5,
    }).connect(grainGain);
    new Tone.Noise('pink').connect(grainFilter).start();

    // ドッ(低いノイズの打音)と、シャッ(高いノイズ): 玉が床に落ちたとき
    const thudFilter = new Tone.Filter({ type: 'lowpass', frequency: 220, Q: 0.7 }).connect(limiter);
    const thud = new Tone.NoiseSynth({
      noise: { type: 'brown' },
      envelope: { attack: 0.003, decay: 0.3, sustain: 0 },
    }).connect(thudFilter);
    const splashFilter = new Tone.Filter({ type: 'highpass', frequency: 3500, Q: 0.6 }).connect(limiter);
    const splashSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.004, decay: 0.38, sustain: 0 },
    }).connect(splashFilter);
    splashSynth.volume.value = -22;

    audio = {
      thud,
      splashSynth,
      whooshGain,
      whooshPan,
      whooshFilter,
      tick,
      tickFilter,
      gwoonGain,
      gwoonPan,
      gwoonFilter,
      fizzGain,
      fizzFilter,
      grainGain,
      grainFilter,
    };
  }

  function soundTick(y) {
    if (!audio) return;
    const now = performance.now();
    if (now - lastTickSound < 120) return;
    lastTickSound = now;
    audio.tickFilter.frequency.value = 2000 + y * 3000; // 高い位置ほど明るい(音程ではなく音色)
    audio.tick.triggerAttackRelease(0.06);
  }
  function soundThud(k) {
    if (!audio) return;
    audio.thud.volume.value = -14 + 10 * k;
    audio.thud.triggerAttackRelease(0.3);
    audio.splashSynth.volume.value = -26 + 8 * k;
    audio.splashSynth.triggerAttackRelease(0.38);
  }
  // 毎フレーム: シューとザラザラの大きさを、今の描き方に合わせる
  function updateSound(pushed) {
    if (!audio) return;
    let fast = 0,
      panSum = 0,
      wSum = 0;
    for (const s of strokes) {
      if (!s.active) continue;
      const k = Math.min(1, s.speed / FAST);
      fast = Math.max(fast, k);
      panSum += (s.pos.x / (worldW / 2)) * (k + 0.01);
      wSum += k + 0.01;
    }
    audio.whooshGain.gain.rampTo(Math.min(0.35, Math.pow(fast, 0.8) * 0.35), 0.08);
    audio.whooshFilter.frequency.rampTo(300 + fast * 2600, 0.08);
    const pan = wSum ? Math.max(-1, Math.min(1, panSum / wSum)) : 0;
    audio.whooshPan.pan.rampTo(pan, 0.1);
    // グオン: 速さに合わせて、音量・明るさ・音程が上がる(ゆっくり追いかけて、うなるように)
    audio.gwoonGain.gain.rampTo(Math.min(0.5, Math.pow(fast, 0.7) * 0.5), 0.1);
    audio.gwoonFilter.frequency.rampTo(150 + fast * 900, 0.12);
    audio.fizzGain.gain.rampTo(Math.pow(fast, 1.5) * 0.12, 0.08);
    audio.fizzFilter.frequency.rampTo(7000 - fast * 2500, 0.08); // 速いほど帯域が広がってシュワッと
    audio.gwoonPan.pan.rampTo(pan * 0.6, 0.1);
    const grain = Math.min(1, pushed / 150);
    audio.grainGain.gain.rampTo(grain * 0.08, 0.1);
    audio.grainFilter.frequency.rampTo(800 + grain * 1200, 0.1);
  }

  // ---------- 入力 ----------
  function receive(event, d = {}) {
    const sourceId = d.sourceId || 'local';
    if (event === 'shake') {
      // 描いている人は自分の玉から、描いていない人は画面の空いている所が盛り上がる
      shakeField?.hear(
        sourceId,
        d,
        active.get(sourceId)?.pos ?? null,
        [...active.values()].map((s) => s.pos)
      );
      return;
    }
    if (event === 'voice') {
      voiceBurst?.hear(sourceId, d);
      return;
    }
    if (event === 'source-left') {
      voiceBurst?.leave(sourceId);
      shakeField?.leave(sourceId);
      const s = active.get(sourceId);
      if (s) endStroke(s);
      active.delete(sourceId);
      return;
    }
    if (event === 'draw-clear') {
      clearDrawing(sourceId);
      return;
    }
    if (event !== 'draw') return;
    drawActivity = Math.min(1, drawActivity + 0.12);
    const p = toWorld(d.x, d.y);
    let current = active.get(sourceId);
    if (d.type === 'start') {
      if (current) endStroke(current);
      active.set(sourceId, newStroke(p, sourceId, d.hue));
      return;
    }
    if (!current) return; // start を取りこぼした場合は無視
    current.target.copy(p); // 筆先はこの位置を追いかける
    current.lastMsg = performance.now();
    if (d.type === 'end') {
      glideStroke(current); // すぐには終わらず、勢いで少し滑ってから終わる
      active.delete(sourceId);
    }
  }

  // HUD 用の数値
  const stats = () => ({
    draw: drawActivity,
    strokes: strokeTotal,
    shakes: shakeField?.count() ?? 0,
    grains: shakeField?.grains() ?? 0, // 振りで飛び散って、舞っている粒
  });

  // ---------- Loop ----------
  // 1 秒 60 回までにそろえる。120 回の画面では、重いときに間隔がばらついてカクついて見え、熱もたまるため。?fps=120 で変えられる
  const FRAME_MS = 1000 / (Number(new URLSearchParams(location.search).get('fps')) || 60);
  let lastFrame = -Infinity;
  const clock = new THREE.Clock();
  renderer.setAnimationLoop((frameAt) => {
    if (frameAt - lastFrame < FRAME_MS - 5) return; // 余裕をとる(75 回の画面で半分に落ちないように)
    lastFrame = frameAt;
    const dt = clock.getDelta(),
      t = clock.elapsedTime,
      now = performance.now();
    const sdt = Math.min(Math.max(dt, 1e-4), 1 / 30); // タブ復帰時などの大きな dt で動きが暴れないようにする

    for (const s of strokes) updateStroke(s, sdt, now);
    // 終わってしばらく経った線は片づける(メモリと毎フレームの処理を減らす)
    for (let i = strokes.length - 1; i >= 0; i--) {
      const st = strokes[i];
      if (!st.active && !st.marker && st.ended && now - st.ended > (ENGRAVE_ON ? ENGRAVE_LIFE * 1000 : 10000)) {
        removeStroke(st);
        strokes.splice(i, 1);
      }
    }
    gridBuilt = false; // マス目は、押しのける必要があるフレームだけ作り直す
    let pushed = 0;
    let pushN = 0;
    for (const s of strokes) {
      if (!s.active) continue;
      pushed += avoidHead(s, now, sdt);
      if (!s.sink && s.speed > PUSH_MIN && pushN < 8) {
        wakePush(s, now); // 速い玉は、まわりの煙を左右へ割る(処理が重くならないよう、1 フレームに 8 人まで)
        pushN++;
      }
    }
    updateResidue(now, sdt, t);
    const heads = [];
    for (const s of strokes) if (s.marker && heads.length < 64) heads.push(s);
    {
      // 玉の光: 強い順に MAX_LIGHTS 個まで
      const lit = heads
        .map((s) => ({ s, w: s.swell * lightAt(s.pos.y) * (0.7 + 0.3 * Math.min(1, s.speed / FAST)) }))
        .filter((o) => o.w > 0.01)
        .sort((a, b) => b.w - a.w)
        .slice(0, MAX_LIGHTS);
      lit.forEach((o, i) => lightU.uLights.value[i].set(o.s.pos.x, o.s.pos.y, LIGHT_R * o.s.size, o.w));
      lightU.uLightN.value = lit.length;
    }
    // 衝撃の一瞬: 落ちた所から左右へ、背景の流体を押し出す(見えない頭を 2 つ、すぐ消える)
    const fieldHeads = [];
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.age += sdt;
      if (b.age > 0.35) {
        bursts.splice(i, 1);
        continue;
      }
      const f = (1 - b.age / 0.35) * b.s;
      for (const side of [-1, 1]) {
        if (b.hx !== undefined) {
          // 空中の衝撃: 進む向きの左右へ、背景の流体を割る
          const nx = -b.hy * side,
            ny = b.hx * side;
          fieldHeads.push({
            tone: b.tone,
            pos: { x: b.x + nx * (0.5 + b.age * 5), y: b.y + ny * (0.5 + b.age * 5) },
            vel: { x: (nx * 14 + b.hx * 4) * f, y: (ny * 14 + b.hy * 4) * f },
          });
        } else
          fieldHeads.push({
            tone: b.tone,
            pos: { x: b.x + side * (0.4 + b.age * 6), y: FLOOR_Y + 0.5 },
            vel: { x: side * 12 * f, y: 3 * f },
          });
      }
    }
    for (const h of heads) if (fieldHeads.length < 60) fieldHeads.push(h);
    field.update(sdt, t, { heads: fieldHeads, worldW });
    // 航跡の発生源: 彗星の頭(速いほど多く出る)
    const emitters = heads.map((s) => ({
      x: s.pos.x,
      y: s.pos.y,
      vx: s.vel.x,
      vy: s.vel.y,
      hue: s.hue,
      rate: 0.25 + 0.75 * Math.min(1, s.speed / FAST),
    }));
    wake.update(sdt, t, { emitters });
    updateParticles(sdt, t);
    updatePlumes(now);
    floor.update(sdt, t);
    voiceBurst?.update(sdt, t, { pixelsPerUnit: (innerHeight * PR * camera.zoom) / WORLD_H });
    shakeField?.update(sdt, { pixelsPerUnit: (innerHeight * PR * camera.zoom) / WORLD_H, heads: fieldHeads });
    updateSound(pushed);
    drawActivity *= Math.pow(0.3, dt);
    // 画面の脈動: 誰か一人を追うのではなく、みんなの勢いの合計で画面全体が呼吸する。
    // 描いている人が多く、速いほど、ぐっと迫って微かに揺れる(飽和するので 50 人でも暴れない)。止まるとゆっくり戻る
    let activity = 0;
    for (const s of strokes) if (s.active && s.marker) activity += Math.min(1, s.speed / FAST);
    const pulseTo = 1 - Math.exp(-activity * PULSE_GAIN);
    const pk = PULSE_W * PULSE_W,
      pc = 2 * (pulseTo > cam.e ? PULSE_ZETA : 0.9) * PULSE_W; // 上がるときは弾み、戻るときはゆったり
    const psteps = Math.ceil(dt / (1 / 120)),
      ph = dt / psteps;
    for (let i = 0; i < psteps; i++) {
      cam.ev += (pk * (pulseTo - cam.e) - pc * cam.ev) * ph;
      cam.e += cam.ev * ph;
    }
    const pe = Math.max(0, cam.e);
    // 焦点: 落ちている玉があれば、その行き先を先読みして少し寄る。衝撃のあとは、しばらく寄ったまま止まって戻る
    let fallN = 0,
      fallX = 0,
      fallNear = 0;
    for (const s of strokes) {
      if (s.mode !== 'fall' || !s.active) continue;
      fallN++;
      fallX += s.pos.x;
      fallNear = Math.max(fallNear, clamp01(1 - (s.pos.y - FLOOR_Y) / 8));
    }
    focus.imp *= Math.exp(-dt / FOCUS_HOLD); // 衝撃の効きは、止めずになめらかに減る
    const crowd = 1 / (1 + activity * 0.18); // 人が多いほど弱める
    let want = 0;
    if (focus.imp > 0.02) want = focus.imp;
    if (fallN) {
      want = Math.max(want, FOCUS_LEAD * (0.4 + 0.6 * fallNear));
      if (focus.imp < 0.1) focus.tx = fallX / fallN;
    }
    want *= crowd;
    focus.k += (want - focus.k) * (1 - Math.exp(-dt * (want > focus.k ? FOCUS_IN : FOCUS_OUT)));
    focus.x += (focus.tx - focus.x) * (1 - Math.exp(-dt * FOCUS_FOLLOW));
    const fk = smooth(clamp01(focus.k));
    camera.zoom = ZOOM_BASE + pe * ZOOM_PUSH + fk * FOCUS_ZOOM;
    camera.updateProjectionMatrix();
    // 画面の端(世界の端)より外は映さない範囲で、焦点を画面の中心へ寄せる
    const limX = (worldW / 2) * (1 - 1 / camera.zoom),
      limY = (WORLD_H / 2) * (1 - 1 / camera.zoom);
    const panX = Math.max(-limX, Math.min(limX, focus.x)) * fk * FOCUS_PAN,
      panY = Math.max(-limY, Math.min(limY, FLOOR_Y + FOCUS_Y)) * fk * FOCUS_PAN;
    camera.position.x = Math.sin(t * 0.9) * SWAY * pe + panX;
    camera.position.y = Math.cos(t * 0.7) * SWAY * 0.7 * pe + panY;
    camera.rotation.z = Math.sin(t * 0.6) * ROLL * pe;

    if (reflRT) {
      // 映り込み: 床を隠して世界を一度撮り、床のシェーダーに渡す(カメラの寄りや揺れも、そのまま反映される)
      camera.updateMatrixWorld();
      reflVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const bg = scene.background,
        prevRT = renderer.getRenderTarget();
      floor.mesh.visible = false;
      scene.background = null;
      renderer.setRenderTarget(reflRT);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(prevRT);
      scene.background = bg;
      floor.mesh.visible = true;
      floor.setReflection(reflRT.texture, reflVP);
    }

    if (composer) {
      bloomPass.strength = Math.min(BLOOM_MAX, BLOOM_STRENGTH * (1 + pe * BLOOM_PULSE));
      composer.render();
    } else renderer.render(scene, camera);
  });

  return { canvas: renderer.domElement, receive, startAudio, stats };
}
