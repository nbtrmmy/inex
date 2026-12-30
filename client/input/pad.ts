import type { Voice } from '../../shared/protocol.ts';
import { BANDS, lumpOf, nextTurn, outlineAt, paceAt } from '../../shared/voice-shape.ts';
import type { Hand } from './motion.ts';

// スマホの画面 = スクリーンの、線だけの姿。ここにあるのは測ったままの信号だけで、色・粒・光になるのは、スクリーンへ届いてから。
// 同じ所から出て、同じ向きへ、同じ広がり方で動くので、スクリーンは、この線がそのまま広がったものに見える。
//  - 描く: 読み取った点と、それを結ぶ直線
//  - 声  : 横一本の線が、声を出した瞬間に、自分の口の形と声質のリボンになり、スクリーンと同じ側から流れる。静まると、すぐ一本の線に戻る
//  - 振り: 手を測るたびに輪が 1 本生まれ、広がる。場所・傾き・盛り上がりは、そのときの角度と手の速度
// 細い線だけ。作り物の揺れ・ぼかしは使わない。色は、いまこの瞬間の線だけが自分の色で、残っていく跡は白。

// ---------- 調整 ----------
const LINE = 1.5; // 線の太さ(px)
const TRACE = 1000; // 指の跡が消えるまでの時間(ms)。古い点から消える
const NOW = 4; // 自分の色になる、いちばん新しい点の数
const DOT = 4; // 読み取った点の大きさ(px)
const HORIZON = 3.4, EYE_HIGH = 6.6, EVEN = 0.45; // world.ts の HORIZON, EYE, EVEN
// 描いた線の奥行き(strokes.ts の同じ名前の値と合わせる)。下ほど手前で太く、上ほど奥で細い。離すと、形のまま地平線へ飛んでいく
const TOP_Y = 3.9, REACH_Y = -1.952; // スマホの上端と下端の、スクリーンでの高さ
const NEAR_LINE = [0.55, 1.6]; // 線の太さの倍率 [いちばん奥, いちばん手前]
const FLY_TIME = 1.5, FLY_FAR = 7, FLY_EASE = 1.9, FLY_BACK = 0.5, FLY_RETURN = 0.07, FLY_IN = 0.12;
const FLING = 7, FLING_LEN = 1.2, FLING_STRAIGHT = 0.975; // 縦へまっすぐ放った線は、飛んでいかない(スクリーンでは、水に落ちるか、浮かんでほどける)
const FLY_KEEP = [0.65, 0.8]; // 飛んでいる間は、この割合だけ、消えるのを遅らせる / それが続く秒数
const WORLD = 10; // 画面の高さを、スクリーンと同じく 10 とする(world.ts の WORLD_H)
// 声(★ = voice-burst.ts の同じ名前の値と合わせる)
const LINES = 6; // リボンの線の数。多いと、絡んで見える
const TRAVEL = 0.8; // 反対側まで流れる秒数。画面が細いので、★ より短くして、1 音の幅を広くとる
const RUSH = 3.2, RUSH_FOR = 0.13; // 話し始めは、声がこの倍の速さで入ってくる / それが収まる秒数
const EASE = 3; // 先でゆっくりになる度合い。小さいほど、先で波が詰まる(★ では 0.55。画面が細く、波がとがるので、ほぼ同じ速さにする)
const SLOW = 0.88; // 低い声(110 Hz)の波が、1 秒に何個入ってくるか。声の振動を、ストロボのようにゆっくり映す
const FINER = 0.7; // 高い声ほど、波をどれだけ細かくするか。1 = 声の高さのまま。大きいと、縦に長い画面ではとがる
const TWIST = 0.36; // リボンの片側の縁は、どれだけ前の振動か(周期に対する割合)。0 だと、ねじれず 1 本に見える
const FINE = 11; // 点の間隔(ms)。点と点は直線で結ぶ(描いた線や、振りの輪と同じ)。小さいと、曲線に見えて、やわらかくなる
const SWEEP = 0.05; // いまの声の大きさが、入口から反対側まで、線全体を走り抜ける秒数
const RADIUS = [2.5, 1.05]; // ★ ふくらむ高さ(中心から、いちばん外の線まで)[低い声, 高い声]。画面の高さに対する割合が、スクリーンの波と同じになる
const SIZE = [[0.42, 1.3], [0.5, 1.8]]; // ★ それに掛ける倍率 [小さな声, 大きな声]。低い声(PULSE_SIZE), 高い声(WILD_SIZE)
const SHARP = 0.4; // 歯の高さ(スクリーンに対する割合)。画面が縦に長いので、同じ高さだと、縦線が並んで見える
const SPREAD = [0.95, 1.35]; // さらに掛ける倍率 [低い声, 高い声]。スクリーンでは粒が輪郭の外まで散るので、見えている縦幅を測って合わせた
// 声の奥行き: 手前から入って、地平線へ小さくなっていく(★ ENTER は、画面からはみ出さないように、少し奥。FARTHEST は ★ REACH)
const ENTER = 0.78, FARTHEST = [3.2, 9], ALONG = 0.6, REACH_TIME = 0.2; // ★ REACH_TIME = 1 / EASE_REACH
const DEEPEN = [0.03, 0.09]; // 声が出ると奥行きがつき、静まると水平に戻る速さ(秒)
// 1 音ごとの姿(★ と同じ測り方。ear.ts)。閉じた響き(ま・ん)では、歯が消えて、なめらかになる
const FIZZ = 0.55; // 息の音(さ・は)で、線が細かく震える幅。本物の音の波形そのもの
const SPLIT = 0.9; // 弾ける音(か・た・ぱ)で、1 か所だけ鋭く折れる高さ
const RING_PACE = 3.2; // 話し始めた瞬間に、線全体に出る山の数(1 秒ぶんの長さあたり)。少ないと、山が画面の中に入らず、ふくらみが遅れて見える
const RISE_TIME = 0.012, FALL_TIME = 0.05; // ふくらむ速さと、収まる速さ(秒)
const FLOAT = 0.08; // 線の高さが、声の高さを追いかける速さ(秒)。線は水平のまま、全体で上下する(途中で折れると、崖のように見える)
const MORPH = 0.025; // 波の形と細かさが、いまの声に追いつく速さ(秒)
const EDGE = [0.04, 0.12]; // 画面の端で、1 本にまとまっていく長さ [入口, 出口](画面の幅に対する割合)
const NEWEST = 1024; // 大きさを測る、いちばん新しい区間の長さ(サンプル数。約 21 ms)
const CERTAIN = 0.6; // ★ 音程がこれよりはっきりしないときは、前の口の形のまま
const SPEECH = [0.13, 0.62]; // ★ 話し声の高さの範囲
const PITCH_GAIN = 1.33; // 高い・低いの差(★ CONTRAST × (1 - OWN))
const LOUD = [-36, -16]; // ★ LOUD_RANGE
const CENTER = [-1, 1.3]; // 線の高さ [低い声, 高い声]。★ CENTER_Y より真ん中寄り。スクリーンの波が見えている範囲の中心に合わせた
// 振り(☆ = shake-field.ts の同じ名前の値と合わせる)
const RING_LINE = 1.25; // 輪の太さ(px)。スクリーンの面白さが引き立つように、描く線と声より、ほんの少し控えめ
const RING_WHITE = 196; // 生まれたすぐ後の輪の白さ(描く線と声は 242)
const RING = 32; // 輪を 1 本残す間隔(ms)
const CORNERS = 48; // 輪の頂点の数
const UNIT = 0.11; // 大地の長さ 1 が、画面の短い辺のどれだけか
const FIRST = 0.7; // 生まれたときの半径
const RUN = [5, 0.28, 7]; // ☆ 広がり方 [弾けて飛び出す長さ, その減速の秒数, そのあとの速さ]
const LIFE = 1100; // 輪が消えるまでの時間(ms)
const MOVE = 0.31; // ☆ 傾けたとき、中心が横へ動く幅(画面の幅に対する割合)
const REACH_Q = [0.95, 0.85], PLACES = [0.62, 4.6]; // ☆ 前後に傾けたときの、遠さの変わり方 [手前へ, 奥へ] と、その範囲。手前へ倒すと、大きく迫る
const HOME = 1.5; // 傾けていないときの遠さ(☆ freeSpot)
const LOWEST = 0.84; // 輪の中心を、画面のこの高さより下へは行かせない(手前へ倒しても、輪が見えるように)
const SQUASH = 0.72; // ☆ 斜めから見ているので、輪は縦につぶれる
const HEIGHT = 4.6, PUNCH = 1.5, WIDE = [1.7, 3.5]; // ☆ 盛り上がる高さ, 振りの強さの効き方, 裾の広さ
const LIFT = 1.8; // 手が動いた側が持ち上がり、反対側が沈む高さ(☆ WAVE。線だけでも向きが読めるように、大きめ)
const FOOT = 2.4; // ☆ START_R。これより内側(山の中)では、波を控えめにする
const REACH = 4.5; // ☆ 広がりながら低くなっていく長さ
const CREST = 3.4, CREST_PUNCH = 1.3, ARM_TURN = 13; // ☆ 素早く回した向きの、とがりの高さ, 効き方, ひねったとき腕が回る速さ
const START = 0.06; // ☆ この強さから、輪が出る
const EYE = 16; // 見ている所までの距離。小さいほど、遠近が強い
const STALE = 200; // これだけ動きの知らせが来なければ、止まったとみなす(ms)
const BACK = '#0c0c0c', WHITE = '#f2f2f2', GRAY = '#777';

type Picture = { away: number; lifted: number | null; left: number; right: number; thrown: boolean }; // ひと続きの絵。away = 何倍の遠さか, lifted = 離した時刻
type Point = { x: number; y: number; at: number; first: boolean; of: Picture }; // x, y は 0〜1
type Column = { at: number; from: number; turn: number; bands: number[]; size: number; lump: number; breath: number; fizz: number; split: number; hum: number }; // 線の、ある時刻の 1 点。turn = 振動の位相, bands = 口の形と声質, from = 生まれたときの、流れの時間, size = そのときのふくらみ, lump = 1 音ごとの太さ, 残りは息・その震え・弾ける音・閉じた響き
type Ring = { hand: Hand; arm: number };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const mix = ([a, b]: number[], k: number) => a + (b - a) * k;
const smooth = (k: number) => k * k * (3 - 2 * k);
const gray = (n: number) => `rgb(${Math.round(n)} ${Math.round(n)} ${Math.round(n)})`;
// スクリーンで光る色と同じ(tones.ts の glowOf)。青や紫も、同じ明るさに見えるようにそろえる
function colorOf(hue: number) {
  const s = 0.9, l = 0.6, part = (n: number) => { const k = (n + hue * 12) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  const raw = [part(0), part(8), part(4)].map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)), light = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  let out = raw.map((c) => c * (light(raw) > 0.6 ? 0.6 / light(raw) : Math.min(1.7, 0.42 / light(raw))));
  const short = 0.42 - light(out);
  if (short > 0) out = out.map((c) => c + (1 - c) * (short / (1 - light(out))));
  return `rgb(${out.map((c) => Math.round(255 * clamp01(c <= 0.0031308 ? c * 12.92 : 1.055 * Math.min(1, c) ** (1 / 2.4) - 0.055))).join(' ')})`;
}
const RISE = Math.sqrt(1 - SQUASH * SQUASH); // 高さが、画面でどれだけ上に見えるか
const AROUND = Array.from({ length: CORNERS }, (_, i) => [Math.cos((i / CORNERS) * Math.PI * 2), Math.sin((i / CORNERS) * Math.PI * 2)]);

export function createPad() {
  const canvas = document.createElement('canvas');
  document.body.prepend(canvas);
  const g = canvas.getContext('2d', { alpha: false })!;
  let w = 0, h = 0, dpr = 1, dirty = true;
  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 3);
    w = innerWidth; h = innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    dirty = true;
  }
  addEventListener('resize', resize);
  resize();

  let on = true;
  let finger = false, trace: Point[] = [], picture: Picture | null = null, drawnAt = 0;
  let deep = 0, reach = 0.5; // 声の線に、どれだけ奥行きがついているか(0〜1), 声の届く遠さ(0〜1)
  let sending = false, mine = WHITE; // mine = その人の色
  let tape: Column[] = [], from = 1, last = 0; // 線の記録。声がない間も続く。from = 声が入ってくる側
  let turn = 0, hz = 150, swell = 0, tone = 0.5, mid = 0.5 - mix(CENTER, 0.5) / WORLD; // turn = 振動の、いまの位相(0〜1)
  let bands = new Array<number>(BANDS).fill(0.6);
  let flow = 0, spoke = -Infinity, beat = -1, beatAt = 0, top = -100, lump = 1, first = true, cracked = 0; // first = 話し始めの音(くびれから始めず、すぐふくらませる)
  let hand: Hand | null = null, handAt = 0, arm = 0;
  let rings: (Ring & { at: number })[] = [];
  let back = 0; // 声がないときのまっすぐな線を、どれだけ引っこめているか(0〜1)

  // 離した絵を、地平線へ飛ばす。すぐにまた触れたら、戻ってくる
  function fly(now: number) {
    const dt = Math.min(0.1, (now - drawnAt) / 1000);
    drawnAt = now;
    for (const p of new Set(trace.map((point) => point.of))) {
      if (p.thrown) continue;
      if (p.lifted === null) p.away = 1 + (p.away - 1) * Math.exp(-dt / FLY_RETURN);
      else p.away = Math.max(p.away, FLY_FAR ** Math.min(1.4, ((now - p.lifted) / 1000 / FLY_TIME) ** FLY_EASE));
    }
  }
  function seenAt({ x, y, of }: Point) {
    const high = (TOP_Y - HORIZON) / (TOP_Y - REACH_Y), to = ((of.left + of.right) / 2) * (1 - FLY_IN) + 0.5 * FLY_IN;
    return [(to + (x - to) / of.away) * w, (high + (y - high) / of.away) * h];
  }
  // 読み取った点と、それを結んだ直線だけ。1 本ずつ、その場所の遠さの太さで引く
  function drawPoints(points: Point[]) {
    points.forEach((p, i) => {
      const [x, y] = seenAt(p), far = Math.min(8, EYE_HIGH / Math.max(0.01, HORIZON - TOP_Y + (TOP_Y - REACH_Y) * p.y)),
        thick = Math.min(NEAR_LINE[1], Math.max(NEAR_LINE[0], 1.9 / far)) / p.of.away ** 0.4, dot = DOT * thick;
      g.lineWidth = LINE * thick;
      g.fillRect(x - dot / 2, y - dot / 2, dot, dot);
      if (p.first || !i) return;
      g.beginPath();
      g.moveTo(...(seenAt(points[i - 1]) as [number, number]));
      g.lineTo(x, y);
      g.stroke();
    });
    g.lineWidth = LINE;
  }
  function drawTrace() {
    drawPoints(trace);
    if (!finger || !on || trace.length < 2) return;
    // 指の下の、いまの点と線だけが、自分の色
    g.strokeStyle = g.fillStyle = mine;
    drawPoints(trace.slice(-NOW));
  }

  // 声の線。リボンの 2 つの縁の間を、等分に埋める。いまの振動の縁だけが自分の色で、ほかは描いた線と同じ白
  function drawVoice(now: number) {
    const seen = tape.filter((c) => flow - c.from < TRAVEL), flat = !on || (deep < 0.01 && seen.every((c) => c.size < 0.0004)), lit = flat ? 1 - back : 1;
    if (on && lit < 0.02) return; // 描いている間と振っている間は、まっすぐな線は出さない
    const near = from > 0 ? 0 : w, y = mid * h, horizon = (0.5 - HORIZON / WORLD) * h, far = mix(FARTHEST, reach);
    // 道のり x(0〜1)の所の、遠さによる縮み方。声がなければ、どこも 1(まっすぐな水平の線)
    const shrink = (x: number) => 1 + (mix([ENTER ** -ALONG, far ** -ALONG], x) ** (1 / ALONG) - 1) * deep, level = (x: number) => horizon + (y - horizon) * shrink(x);
    let i = tape.length - 1;
    const points = flat ? [] : seen.reverse().map((c) => {
      const x = (1 - Math.exp(-(flow - c.from) / EASE)) / (1 - Math.exp(-TRAVEL / EASE));
      // ふくらみは、流れてくるのを待たずに、いまの声の大きさが、線全体を走り抜ける
      while (i > 0 && tape[i].at > now - x * SWEEP * 1000) i--;
      const base = level(x), size = shrink(x) * tape[i].size * smooth(clamp01(x / EDGE[0])) * smooth(clamp01((1 - x) / EDGE[1])) * h;
      const body = size * c.lump * (1 - 0.6 * c.breath), sharp = SHARP * (1 - c.hum), extra = size * (FIZZ * c.breath * c.fizz + SPLIT * c.split);
      return [(from > 0 ? x : 1 - x) * w, base, body * outlineAt(c.bands, c.turn, sharp) + extra, body * outlineAt(c.bands, c.turn - TWIST, sharp) - size * SPLIT * c.split + size * FIZZ * c.breath * c.fizz];
    });
    if (!on) g.setLineDash([6, 8]);
    for (let k = flat ? 0 : LINES - 1; k >= 0; k--) {
      const u = k / (LINES - 1);
      g.strokeStyle = !on ? GRAY : k ? WHITE : mine;
      g.globalAlpha = lit;
      g.beginPath();
      g.moveTo(near, flat ? y : level(0));
      for (const [x, base, one, two] of points) g.lineTo(x, base - one - (two - one) * u);
      g.lineTo(w - near, flat ? y : level(1));
      g.stroke();
    }
    g.globalAlpha = 1;
    g.setLineDash([]);
  }

  // 輪 1 本。t = 生まれてからの秒数
  function drawRing({ hand: { pose, roll, pitch, strength, x: vx, y: vy, rollSpeed, pitchSpeed, twistSpeed }, arm }: Ring, t: number) {
    const far = Math.min(PLACES[1], Math.max(PLACES[0], HOME * Math.exp(pitch * REACH_Q[pitch < 0 ? 0 : 1]))),
      unit = UNIT * Math.min(w, h) * (HOME / far) ** (1 - EVEN), // 手前ほど大きい。傾けていないときは、もとの大きさ
      out = RUN[0] * (1 - Math.exp(-t / RUN[1])) + RUN[2] * t, r = FIRST + out,
      cx = (0.5 + roll * MOVE) * w, cy = Math.min(LOWEST, 0.5 - (HORIZON - EYE_HIGH / far) / WORLD) * h,
      wide = r / mix(WIDE, strength), hill = HEIGHT * strength ** PUNCH * Math.exp(-1.1 * wide * wide),
      size = Math.hypot(vx, vy), low = Math.min(1, r / FOOT) / Math.sqrt(1 + out / REACH), lift = size > 0 ? (LIFT * low) / size ** 0.35 : 0,
      flick = Math.hypot(rollSpeed, pitchSpeed), crest = CREST * low;
    g.beginPath();
    for (const [c, s] of AROUND) {
      const ahead = flick > 0 ? Math.max(0, (rollSpeed * c + pitchSpeed * s) / flick) : 0, blade = Math.cos(Math.atan2(s, c) - arm) ** 6,
        up = hill + (vx * c + vy * s) * lift + crest * (flick ** CREST_PUNCH * ahead * ahead + Math.abs(twistSpeed) ** CREST_PUNCH * blade);
      // 大地の点(右, 高さ, 手前)を、スマホの傾きのとおりに傾けて、斜め上から見る
      const [right, high, near] = pose.map((axis) => axis[0] * c * r + axis[1] * up - axis[2] * s * r),
        size = (EYE / Math.max(4, EYE - near * RISE - high * SQUASH)) * unit;
      g.lineTo(cx + right * size, cy - (high * RISE - near * SQUASH) * size);
    }
    g.closePath();
    g.stroke();
  }

  function frame(now: number) {
    requestAnimationFrame(frame);
    if (hand && now - handAt > STALE) { hand = null; dirty = true; }
    // 何も届いていなければ、描き直さない(電池と熱のため)
    if (!dirty && !trace.length && !rings.length) return;
    dirty = false;
    fly(now);
    trace = trace.filter((p) => now - p.at - (p.of.lifted === null ? 0 : Math.min((now - p.of.lifted) / 1000, FLY_KEEP[1]) * FLY_KEEP[0] * 1000) < TRACE);
    rings = on ? rings.filter((r) => now - r.at < LIFE) : [];
    const swing = on && hand?.awake ? hand : null;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = BACK;
    g.fillRect(0, 0, w, h);
    g.lineJoin = 'bevel';
    g.lineWidth = LINE;
    // 描いている間と振っている間は、声がなければ、線を引っこめる
    back += ((finger || swing ? 1 : 0) - back) * 0.15;
    drawVoice(now);
    // 振り: 外の輪ほど古く、暗い。生まれたばかりの輪だけが、自分の色
    g.lineWidth = RING_LINE;
    for (const r of rings) {
      const age = (now - r.at) / LIFE;
      g.strokeStyle = gray(12 + (RING_WHITE - 12) * (1 - age));
      drawRing(r, (now - r.at) / 1000);
    }
    g.strokeStyle = mine;
    if (swing) drawRing({ hand: swing, arm }, 0);
    g.lineWidth = LINE;
    g.strokeStyle = g.fillStyle = on ? WHITE : GRAY;
    drawTrace();
  }
  requestAnimationFrame(frame);

  return {
    canvas,
    connected(yes: boolean) { on = yes; dirty = true; },
    color(hue: number) { mine = colorOf(hue); dirty = true; },
    // x, y は 0〜1
    touch(x: number, y: number) {
      const now = performance.now();
      if (!picture || (picture.lifted !== null && now - picture.lifted > FLY_BACK * 1000)) picture = { away: 1, lifted: null, left: x, right: x, thrown: false };
      Object.assign(picture, { lifted: null, left: Math.min(picture.left, x), right: Math.max(picture.right, x) });
      trace.push({ x, y, at: now, first: !finger, of: picture });
      finger = dirty = true;
    },
    release() {
      finger = false; dirty = true;
      if (!picture || picture.lifted !== null) return;
      picture.lifted = performance.now();
      // スクリーンと同じ大きさ(横も縦も)で測る
      const tall = TOP_Y - REACH_Y, step = (a: Point, b: Point) => Math.hypot(((a.x - b.x) * w * tall) / h, (a.y - b.y) * tall), end = trace.at(-1);
      let i = trace.length - 1, long = 0;
      while (i > 0 && !trace[i].first && long < FLING_LEN) { long += step(trace[i], trace[i - 1]); i--; }
      if (!end || long < FLING_LEN * 0.6) return;
      const high = Math.abs(end.y - trace[i].y) * tall, direct = step(end, trace[i]);
      if (direct > FLING_STRAIGHT * long && high > direct * 0.71 && high / Math.max(0.001, (end.at - trace[i].at) / 1000) > FLING) { picture.thrown = true; picture = null; }
    },
    // マイクの音そのもの(null = 止まった)。voice = スクリーンへ送っている声(null = 声ではない)。side = 入ってくる側
    wave(raw: Float32Array | null, voice: Voice | null, side: number) {
      dirty = true;
      const now = performance.now(), passed = Math.min(1000, now - last), toward = (secs: number) => 1 - Math.exp(-passed / 1000 / secs),
        begins = !sending && !!voice;
      sending = !!raw && !!voice;
      if (begins) spoke = now;
      const began = flow;
      flow += (passed / 1000) * (1 + (RUSH - 1) * Math.exp(-(now - spoke) / 1000 / RUSH_FOR));
      last = now;
      from = side;
      if (!raw) { tape = []; swell = deep = 0; return; }
      if (voice && (begins || (voice.clarity ?? 1) >= CERTAIN)) {
        const morph = begins ? 1 : toward(MORPH);
        if (voice.pitch !== undefined) {
          hz += (70 * (1000 / 70) ** voice.pitch - hz) * morph; // voice-analysis.ts の pitch の逆
          tone = clamp01(0.5 + ((voice.pitch - SPEECH[0]) / (SPEECH[1] - SPEECH[0]) - 0.5) * PITCH_GAIN);
        }
        const heard = voice.bands;
        if (heard) bands = bands.map((b, i) => b + (heard[i] - b) * morph);
        // 声の前から流れていたまっすぐな線も、同じ形で鳴る(反対側まで流れるのを待たせない)
        if (begins) for (const c of tape) if (c.size < 0.01) { c.bands = bands; c.lump = 1; c.turn = turn - (flow - c.from) * RING_PACE; }
      }
      mid += (0.5 - mix(CENTER, tone) / WORLD - mid) * toward(FLOAT);
      // 大きさは、送る間隔を待たずに、画面を描くたびに、いちばん新しい音から測る
      let loud = 0, db = -100;
      if (voice) {
        let energy = 0;
        for (let i = raw.length - NEWEST; i < raw.length; i++) energy += raw[i] * raw[i];
        db = 10 * Math.log10(energy / NEWEST + 1e-10);
        loud = clamp01((db - LOUD[0]) / (LOUD[1] - LOUD[0]));
      }
      const asked = voice ? (mix(RADIUS, tone) * mix(SPREAD, tone) * mix([mix(SIZE[0], loud), mix(SIZE[1], loud)], tone * tone)) / WORLD : 0;
      deep += ((voice ? 1 : 0) - deep) * toward(DEEPEN[voice ? 0 : 1]);
      if (voice) reach += (loud - reach) * toward(REACH_TIME);
      swell += (asked - swell) * toward(asked > swell ? RISE_TIME : FALL_TIME);
      if (swell < 0.002) swell = 0;

      // 1 音ごとの姿
      const [breath, burst, hum, now8] = voice?.sound ?? [0, 0, 0, beat];
      if (begins) { top = db; lump = 1; first = true; }
      if (voice && now8 !== beat) { first = begins; beat = now8; beatAt = now; turn = nextTurn(turn); }
      const since = (now - beatAt) / 1000;
      top = Math.max(db, top - (6 * passed) / 1000);
      lump += ((voice ? lumpOf(db, top, first ? Infinity : since) : 0.3) - lump) * toward(0.018);
      const split = burst > 0.15 && cracked <= 0.15 ? burst : 0; // 弾けた瞬間の 1 点だけ
      cracked = burst;
      let peak = 0.004;
      if (breath > 0.02) for (let i = raw.length - NEWEST; i < raw.length; i++) peak = Math.max(peak, Math.abs(raw[i]));
      // 声の振動を、ストロボのようにゆっくり映しながら、線の続きに足す
      const steps = Math.max(1, Math.round(((flow - began) * 1000) / FINE));
      for (let i = 1; i <= steps; i++) {
        turn += (paceAt(since, SLOW * (hz / 110) ** FINER) * passed) / 1000 / steps;
        const heardAt = raw.length - 1 - Math.round(((steps - i) / steps) * (NEWEST - 1));
        tape.push({ at: now - passed * (1 - i / steps), from: began + ((flow - began) * i) / steps, turn, bands, size: swell, lump, breath, fizz: breath > 0.02 ? raw[heardAt] / peak : 0, split: i === steps ? split : 0, hum });
      }
      while (flow - tape[0].from > TRAVEL * 1.2) tape.splice(0, 20);
    },
    move(now: Hand) {
      const at = performance.now(), dt = Math.min(0.05, (at - handAt) / 1000);
      hand = now; handAt = at; dirty = true;
      arm -= now.twistSpeed * ARM_TURN * dt;
      const moving = Math.max(now.strength, Math.hypot(now.rollSpeed, now.pitchSpeed, now.twistSpeed)) > START;
      if (moving && at - (rings.at(-1)?.at ?? -Infinity) >= RING - 8) rings.push({ hand: now, arm, at }); // 測る間隔のゆらぎで、1 回飛ばさないように
    },
  };
}
