import type { Voice } from '../../shared/protocol.ts';
import type { Hand } from './motion.ts';

// スマホの画面 = スクリーンの、線だけの姿。ここにあるのは測ったままの信号だけで、色・粒・光になるのは、スクリーンへ届いてから。
// 同じ所から出て、同じ向きへ、同じ広がり方で動くので、スクリーンは、この線がそのまま広がったものに見える。
//  - 描く: 読み取った点と、それを結ぶ直線
//  - 声  : 横一本の線が、自分の声の形にふくらみ、リボンのようにねじれながら、スクリーンと同じ側から流れる。静まると、また一本の線に戻る
//  - 振り: 手を測るたびに輪が 1 本生まれ、広がる。場所・傾き・盛り上がりは、そのときの角度と手の速度
// 白黒の細い線だけ。作り物の揺れ・ぼかし・色は使わない。

// ---------- 調整 ----------
const LINE = 1.5; // 線の太さ(px)
const TRACE = 1000; // 指の跡が消えるまでの時間(ms)。古い点から消える
const DOT = 4; // 読み取った点の大きさ(px)
const WORLD = 10; // 画面の高さを、スクリーンと同じく 10 とする(world.ts の WORLD_H)
// 声(★ = voice-burst.ts の同じ名前の値と合わせる)
const LINES = 6; // リボンの線の数。多いと、絡んで見える
const THIN = 1.4; // その太さ(px)
const CLEAR = 0.6; // 1 本の濃さ。重なる所ほど明るくなる
const TRAVEL = 1.2; // ★ 反対側まで流れる秒数
const EASE = 3; // 先でゆっくりになる度合い。小さいほど、先で波が詰まる(★ では 0.55。画面が細く、波がとがるので、ほぼ同じ速さにする)
const SLOW = 0.88; // 低い声(110 Hz)の波が、1 秒に何個入ってくるか。声の振動を、ストロボのようにゆっくり映す
const FINER = 0.7; // 高い声ほど、波をどれだけ細かくするか。1 = 声の高さのまま。大きいと、縦に長い画面ではとがる
const TWIST = 0.36; // リボンの片側の縁は、どれだけ前の振動か(周期に対する割合)。0 だと、ねじれず 1 本に見える
const TWIST_AGE = 8; // 同じく、何回前に測った形か。声の移り変わりが、ねじれの違いになる
const TONES = [1, 0.5, 0.2]; // 残す倍音と、その強さ。大きなうねりだけを残す。後ろを強くするほど、細かくギザギザになる
const FINE = 4; // 点の間隔(ms)
const CYCLE = 64; // 1 周期を読む細かさ
const RADIUS = [2.5, 1.05]; // ★ ふくらむ高さ(中心から、いちばん外の線まで)[低い声, 高い声]。画面の高さに対する割合が、スクリーンの波と同じになる
const SIZE = [[0.42, 1.3], [0.5, 1.8]]; // ★ それに掛ける倍率 [小さな声, 大きな声]。低い声(PULSE_SIZE), 高い声(WILD_SIZE)
const SPREAD = [1.2, 1.7]; // さらに掛ける倍率 [低い声, 高い声]。スクリーンでは粒が輪郭の外まで散るので、見えている縦幅を測って合わせた
const RISE_TIME = 0.05, FALL_TIME = 0.13; // ふくらむ速さと、収まる速さ(秒)
const FLOAT = 0.22; // 線の高さが、声の高さを追いかける速さ(秒)。線は水平のまま、全体で上下する(途中で折れると、崖のように見える)
const MORPH = 0.09; // 波の形と細かさが、いまの声に追いつく速さ(秒)
const SOFT = 0.035; // 線を足すときに、形とふくらみをもう一度なめらかに追いかける速さ(秒)。声は 1 秒に数十回しか測らないので、そのままだと山の先が折れる
const CERTAIN = 0.7; // 音程がこれよりはっきりしないとき(出し終わりなど)は、前の高さと形のまま。聞きまちがいで、波が細かく乱れないように
const EDGE = [0.18, 0.35]; // 画面の端で、1 本にまとまっていく長さ [入口, 出口](画面の幅に対する割合)
const LOWEST = 80; // 山を探すときの、いちばん低い声(Hz)
const SPEECH = [0.13, 0.62]; // ★ 話し声の高さの範囲
const PITCH_GAIN = 1.33; // 高い・低いの差(★ CONTRAST × (1 - OWN))
const LOUD = [-36, -16]; // ★ LOUD_RANGE
const CENTER = [-1, 1.3]; // 線の高さ [低い声, 高い声]。★ CENTER_Y より真ん中寄り。スクリーンの波が見えている範囲の中心に合わせた
// 振り(☆ = shake-field.ts の同じ名前の値と合わせる)
const RING = 32; // 輪を 1 本残す間隔(ms)
const CORNERS = 48; // 輪の頂点の数
const UNIT = 0.11; // 大地の長さ 1 が、画面の短い辺のどれだけか
const FIRST = 0.7; // 生まれたときの半径
const RUN = [5, 0.28, 7]; // ☆ 広がり方 [弾けて飛び出す長さ, その減速の秒数, そのあとの速さ]
const LIFE = 1100; // 輪が消えるまでの時間(ms)
const MOVE = [0.31, 2.7]; // ☆ 傾けたとき、中心が動く幅 [横: 画面の幅に対する割合, 縦]
const HOME = -0.5; // 中心の高さ(☆ freeSpot)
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

type Point = { x: number; y: number; at: number; first: boolean }; // x, y は 0〜1
type Column = { at: number; one: number; two: number }; // 線の、ある時刻の 1 点。one と two = リボンの両側の縁(画面の高さに対する割合)
type Shape = number[][]; // 倍音ごとの [cos, sin] の強さ
type Ring = { hand: Hand; arm: number };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const mix = ([a, b]: number[], k: number) => a + (b - a) * k;
const smooth = (k: number) => k * k * (3 - 2 * k);
const gray = (n: number) => `rgb(${Math.round(n)} ${Math.round(n)} ${Math.round(n)})`;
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
  let finger = false, trace: Point[] = [];
  let sending = false, skew = 0, way = 1; // way = -1 は、マイクの上下が逆
  let tape: Column[] = [], from = 1, last = 0; // 線の記録。声がない間も続く。from = 声が入ってくる側
  let turn = 0, hz = 150, swell = 0, tone = 0.5, mid = 0.5 - mix(CENTER, 0.5) / WORLD; // turn = 振動の、いまの位相(0〜1)
  let soft = { size: 0, one: TONES.map(() => [0, 0]), two: TONES.map(() => [0, 0]) }; // いま線に足している、ふくらみと、両側の縁の形
  let shapes: Shape[] = []; // 最近の声の形。新しい順
  let hand: Hand | null = null, handAt = 0, arm = 0;
  let rings: (Ring & { at: number })[] = [];
  let back = 0; // 声の古い線を、どれだけ引っこめているか(0〜1)

  // 読み取った点と、それを結んだ直線だけ
  function drawTrace() {
    g.beginPath();
    trace.forEach((p, i) => (p.first || !i ? g.moveTo(p.x * w, p.y * h) : g.lineTo(p.x * w, p.y * h)));
    g.stroke();
    for (const p of trace) g.fillRect(p.x * w - DOT / 2, p.y * h - DOT / 2, DOT, DOT);
  }

  // 声の線。リボンの 2 つの縁の間を、等分に埋める。縁どうしが交わる所で、線が集まって明るくなる
  function drawVoice(now: number) {
    const seen = tape.filter((c) => now - c.at < TRAVEL * 1000), flat = !on || seen.every((c) => Math.abs(c.one) + Math.abs(c.two) < 0.0004),
      lit = 1 - (flat ? 1 : 0.5) * back;
    if (on && lit < 0.02) return; // 描いている間と振っている間は、まっすぐな線は出さない
    const points = seen.map(({ at, one, two }) => {
      const x = (1 - Math.exp(-(now - at) / 1000 / EASE)) / (1 - Math.exp(-TRAVEL / EASE)),
        size = smooth(clamp01(x / EDGE[0])) * smooth(clamp01((1 - x) / EDGE[1])) * h;
      return [(from > 0 ? x : 1 - x) * w, one * size, two * size];
    });
    const near = from > 0 ? 0 : w, y = mid * h;
    g.strokeStyle = on ? `rgb(242 242 242 / ${(flat ? 1 : CLEAR) * lit})` : GRAY;
    if (!on) g.setLineDash([6, 8]);
    if (!flat) { g.globalCompositeOperation = 'lighter'; g.lineWidth = THIN; }
    for (let k = 0; k < (flat ? 1 : LINES); k++) {
      const u = k / (LINES - 1);
      g.beginPath();
      g.moveTo(w - near, y);
      if (on) for (const [x, one, two] of points) g.lineTo(x, y - one - (two - one) * u);
      g.lineTo(near, y);
      g.stroke();
    }
    g.globalCompositeOperation = 'source-over';
    g.lineWidth = LINE;
    g.setLineDash([]);
  }

  // 位相 at(0〜1)での、波の高さ
  const wave = (shape: Shape | undefined, at: number) => shape?.reduce((sum, [c, s], n) => { const a = (n + 1) * at * Math.PI * 2; return sum + c * Math.cos(a) + s * Math.sin(a); }, 0) ?? 0;
  // 切り出す場所は、測るたびに少し飛ぶ。前の形といちばん重なる所まで回して、波が途中で折れないようにする
  function align(shape: Shape, before: Shape) {
    let best = -Infinity, turned = shape;
    for (let i = 0; i < CYCLE; i++) {
      const moved = shape.map(([c, s], n) => { const a = ((n + 1) * i * Math.PI * 2) / CYCLE, x = Math.cos(a), y = Math.sin(a); return [c * x + s * y, s * x - c * y]; }),
        fit = moved.reduce((sum, [c, s], n) => sum + c * before[n][0] + s * before[n][1], 0);
      if (fit > best) { best = fit; turned = moved; }
    }
    turned.forEach((c, n) => { shape[n] = c; });
  }

  // 輪 1 本。t = 生まれてからの秒数
  function drawRing({ hand: { pose, roll, pitch, strength, x: vx, y: vy, rollSpeed, pitchSpeed, twistSpeed }, arm }: Ring, t: number) {
    const unit = UNIT * Math.min(w, h), out = RUN[0] * (1 - Math.exp(-t / RUN[1])) + RUN[2] * t, r = FIRST + out,
      cx = (0.5 + roll * MOVE[0]) * w, cy = (0.5 - (HOME + pitch * MOVE[1]) / WORLD) * h,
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
    trace = trace.filter((p) => now - p.at < TRACE);
    rings = on ? rings.filter((r) => now - r.at < LIFE) : [];
    const swing = on && hand?.awake ? hand : null;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = BACK;
    g.fillRect(0, 0, w, h);
    g.lineJoin = 'bevel';
    g.lineWidth = LINE;
    // 描いている間と振っている間は、その跡がよく見えるように、声は暗くする
    back += ((finger || swing ? 1 : 0) - back) * 0.15;
    drawVoice(now);
    // 振り: 外の輪ほど古く、暗い
    for (const r of rings) {
      const age = (now - r.at) / LIFE;
      g.strokeStyle = gray(12 + 200 * (1 - age));
      drawRing(r, (now - r.at) / 1000);
    }
    g.strokeStyle = g.fillStyle = on ? WHITE : GRAY;
    if (swing) drawRing({ hand: swing, arm }, 0);
    drawTrace();
  }
  requestAnimationFrame(frame);

  return {
    canvas,
    connected(yes: boolean) { on = yes; dirty = true; },
    // x, y は 0〜1
    touch(x: number, y: number) {
      trace.push({ x, y, at: performance.now(), first: !finger });
      finger = dirty = true;
    },
    release() { finger = false; dirty = true; },
    // マイクの音そのもの(null = 止まった)。voice = スクリーンへ送っている声(null = 声ではない)。side = 入ってくる側。rate = 1 秒の点の数
    wave(raw: Float32Array | null, voice: Voice | null, side: number, rate = 48000) {
      dirty = true;
      const now = performance.now(), passed = Math.min(TRAVEL * 1000, now - last), toward = (secs: number) => 1 - Math.exp(-passed / 1000 / secs),
        begins = !sending && !!voice;
      sending = !!raw && !!voice;
      last = now;
      from = side;
      if (!raw) { tape = []; swell = soft.size = 0; return; }
      if (voice && (begins || (voice.clarity ?? 1) >= CERTAIN)) {
        // いちばん新しい所で、いちばん高い山を探す。声の周期にそろうので、波がつながる
        const end = raw.length - 1;
        let top = end, peak = 0, low = 0;
        for (let i = end - Math.round(rate / LOWEST); i <= end; i++) {
          if (raw[i] * way > raw[top] * way) top = i;
          peak = Math.max(peak, raw[i]);
          low = Math.max(low, -raw[i]);
        }
        // 鋭い山が、いつも上を向くように。マイクの上下は端末ごとに違い、耳には同じに聞こえる
        skew += ((peak - low) / Math.max(1e-4, peak, low) - skew) * 0.1;
        if (Math.abs(skew) > 0.15) way = Math.sign(skew);

        const heard = 70 * (1000 / 70) ** (voice.pitch ?? 0.5), // voice-analysis.ts の pitch の逆
          long = rate / heard, shape: Shape = TONES.map(() => [0, 0]);
        // 測った 1 周期から、大きなうねりだけを取り出す。いちばん高い山を 1 にそろえて、形だけにする
        for (let i = 0; i < CYCLE; i++) {
          const v = raw[Math.max(0, Math.round(top - long + (i / CYCLE) * long))] * way;
          shape.forEach((c, n) => { const a = ((n + 1) * i * Math.PI * 2) / CYCLE; c[0] += v * TONES[n] * Math.cos(a); c[1] += v * TONES[n] * Math.sin(a); });
        }
        // 線がほぼ平らなら、前の声の形は忘れて始める。残すと、途中で形が急に入れかわり、線が折れる
        const fresh = begins && swell < 0.01;
        if (fresh) shapes = [];
        const all = Math.max(...Array.from({ length: CYCLE }, (_, i) => Math.abs(wave(shape, i / CYCLE)))) || 1, morph = fresh ? 1 : toward(MORPH), before = shapes[0];
        if (before) align(shape, before);
        hz += (heard - hz) * morph;
        shapes.unshift(shape.map((c, n) => c.map((v, i) => { const old = before?.[n][i] ?? v / all; return old + (v / all - old) * morph; })));
        shapes.length = Math.min(shapes.length, TWIST_AGE + 1);
        if (voice.pitch !== undefined) tone = clamp01(0.5 + ((voice.pitch - SPEECH[0]) / (SPEECH[1] - SPEECH[0]) - 0.5) * PITCH_GAIN);
      }
      mid += (0.5 - mix(CENTER, tone) / WORLD - mid) * toward(FLOAT);
      // 声が静まれば、ふくらみも収まって、1 本の線に戻る
      const loud = voice ? clamp01((20 * Math.log10(voice.volume / 5) - LOUD[0]) / (LOUD[1] - LOUD[0])) : 0,
        asked = voice ? (mix(RADIUS, tone) * mix(SPREAD, tone) * mix([mix(SIZE[0], loud), mix(SIZE[1], loud)], tone * tone)) / WORLD : 0;
      swell += (asked - swell) * toward(asked > swell ? RISE_TIME : FALL_TIME);
      if (swell < 0.0002) swell = 0;

      // 声の振動を、ストロボのようにゆっくり映しながら、線の続きに足す
      const shape = shapes[0], old = shapes[TWIST_AGE] ?? shapes.at(-1), steps = Math.max(1, Math.round(passed / FINE)),
        near = 1 - Math.exp(-passed / steps / 1000 / SOFT), ease = (from: Shape, to: Shape | undefined) => from.forEach((c, n) => c.forEach((v, i) => { c[i] = v + ((to?.[n][i] ?? v) - v) * near; }));
      for (let i = 1; i <= steps; i++) {
        soft.size += (swell - soft.size) * near;
        if (!swell && soft.size < 0.0002) soft.size = 0;
        ease(soft.one, shape);
        ease(soft.two, old);
        turn = (turn + (SLOW * (hz / 110) ** FINER * passed) / 1000 / steps) % 1;
        tape.push({ at: now - passed * (1 - i / steps), one: soft.size && soft.size * wave(soft.one, turn), two: soft.size && soft.size * wave(soft.two, turn - TWIST) });
      }
      while (now - tape[0].at > TRAVEL * 1200) tape.splice(0, 50);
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
