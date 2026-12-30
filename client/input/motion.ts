import type { Shake } from '../../shared/protocol.ts';

// スマホの揺れ(devicemotion)から、手の速度を求める。右・上・手前(持っている人のほう)が +、いちばん強い振りの長さが 1。
// あわせて、スマホの角度も求める(-1〜1)。roll: 右が下 = +, pitch: 振り始めの持ち方より奥へ倒す = +, twist: 右へひねる = +。
// away は、手前(-1)か奥(1)か。その人の持ち方ではなく、重力に対する本当の角度だけで決まる。
// 回す速さ(角度の変わる速さ)も求める(-1〜1)。rollSpeed: 右へ倒す = +, pitchSpeed: 奥へ倒す = +, twistSpeed: 上から見て右へ回す = +。
// 加速度は、振りの終わりで逆を向く(止めるときの力)ので、そのままでは向きにならない。短い間だけ足し合わせて、速度にする。
const FULL = 2.6; // いちばん強い振りとみなす手の速さ(m/s)。実機で要調整
const QUIET = 0.45; // これより遅い動きは、振っていないとみなす(歩く・持ち直す)
const FORGET = 1; // 足し合わせた速度を忘れる時間(秒)。長いと、ずれがたまる。短いと、止めたあとに逆向きの膜が出る
const REST = 1.5; // 加速度がこれより小さい状態が(m/s²)
const REST_TIME = 0.05; // この秒数続いたら、手は止まったとみなし、
const SETTLE = 0.04; // この速さで 0 に戻す(止めたあとに、逆向きの膜が出ないように)
export const GLOW = 2.5; // 手を止めてから、角度を伝え続ける秒数(shake-field.js の HOLD と合わせる)
const ROLL = 0.75; // これだけ傾けたら、いっぱい(ラジアン。約 43 度)
const PITCH = 0.7;
const AWAY = [15, 60].map((n) => (n * Math.PI) / 180); // 立てた角度で手前の山、寝かせた角度で奥の山 [これ以下で、いちばん手前, これ以上で、いちばん奥](0 = 垂直に立てる, 90 度 = 画面を真上に向けて寝かせる。さらに向こうへ倒しても、奥のまま)。実機で要調整
const AWAY_TIME = 0.06; // その角度をならす秒数(振りの揺れで、場所ががたつかないように)
const TWIST = 1.1; // これだけひねったら、いっぱい
const UNTWIST = 1.4; // ひねりがほどける時間(秒)
const SPIN_FULL = 10; // いちばん速い回し方とみなす速さ(ラジアン/秒。約 570 度/秒)。実機で要調整
const SPIN_QUIET = 1; // これより遅い回し方は 0(ゆっくり傾けるときは、場所だけが動く)
const SPIN_WAKE = 2.5; // 止まっているとき、これより速く回したら、振ったとみなす(持ち直す・画面をのぞく動きでは始めない)
const SIGN_TIME = 0.2; // 使い始めのこの秒数で、符号の決まりを見分ける

type Vec = number[];
type Turn = { alpha: number; beta: number; gamma: number };
type Axes = { x: number | null; y: number | null; z: number | null };
export interface Hand extends Required<Shake> {
  awake: boolean; // 振っているか、手を止めて間もない
  // ここから下は、手元の画面だけで使う(送らない)
  pose: Vec[]; // スマホの向き。スマホの上の点との内積が、持っている人から見た右・上・手前になる。いつもの持ち方で、正面を向く
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec) => {
  const n = Math.hypot(...a);
  return n > 1e-6 ? a.map((v) => v / n) : null;
};
// 向き(持っている人から見た右・上・手前)を、四元数 x, y, z, w にする
function facingOf([r, u, n]: Vec[]): Vec {
  const w = Math.sqrt(Math.max(0, 1 + r[0] + u[1] + n[2])) / 2,
    x = Math.sqrt(Math.max(0, 1 + r[0] - u[1] - n[2])) / 2,
    y = Math.sqrt(Math.max(0, 1 - r[0] + u[1] - n[2])) / 2,
    z = Math.sqrt(Math.max(0, 1 - r[0] - u[1] + n[2])) / 2;
  return [n[1] < u[2] ? -x : x, r[2] < n[0] ? -y : y, u[0] < r[1] ? -z : z, w].map(limit);
}
const limit = (n: number) => Math.min(1, Math.max(-1, n));
// 回転の速さは、端末によって軸の並びと符号が違うことがある。重力の動きといちばん合う読み方を使う
const READINGS = [1, -1].flatMap((s) => [(r: Turn) => [r.beta * s, r.gamma * s, r.alpha * s], (r: Turn) => [r.alpha * s, r.beta * s, r.gamma * s]]);
const read = (a?: Axes | null): Vec | null => {
  const list = a ? [a.x, a.y, a.z] : [];
  return list.length && list.every((n) => Number.isFinite(n)) ? (list as Vec) : null;
};

export function createSwing() {
  const v = [0, 0, 0];
  let gravity: Vec | null = null, // 重力だけの向き(持ち上げている向き = 上)
    age = 0,
    facing = 0,
    sign = 0, // 端末の符号。iPhone は規格と逆
    rest = 0,
    still = Infinity, // 最後に振ってからの秒数
    neutral: number | null = null, // 振り始めの、前後の傾き
    leaning: number | null = null, // ならした、前後の傾き
    turned = 0, // ひねった角度
    yaw = 0, // そのうち、まっすぐ上を向いた軸のまわりの分(残りは、重力の向きから分かる)
    upBefore: Vec | null = null;
  const miss = READINGS.map(() => 0); // 読み方ごとの、重力の動きとのずれ

  // free = 重力を除いた加速度(ない端末もある), all = 重力込み, dt = 前からの秒数, rate = 回転の速さ(度/秒。ない端末もある)
  function step(freeAxes: Axes | null, allAxes: Axes | null, dt: number, rateOf: { alpha: number | null; beta: number | null; gamma: number | null } | null = null): Hand | null {
    const free = read(freeAxes),
      all = read(allAxes);
    if (!all || !(dt > 0)) return null;
    dt = Math.min(dt, 0.05);
    // 重力 = 重力込み - 重力なし。重力なしが分からない端末では、ゆっくりした成分を重力とみなす
    const g: Vec = free ? all.map((n, i) => n - free[i]) : gravity ? gravity.map((n, i) => n + (all[i] - n) * (1 - Math.exp(-dt / 0.4))) : all;
    gravity = g;
    const a = free ?? all.map((n, i) => n - g[i]);

    // 使い始めは画面を見ているので、画面の表か上の端が、上を向いているはず。逆なら、符号が逆の端末(iPhone)
    age += dt;
    if (!sign) {
      facing += g[1] + g[2];
      if (age < SIGN_TIME) return null;
      sign = facing < 0 ? -1 : 1;
    }
    const up = unit(g.map((n) => n * sign));
    if (!up) return null;
    // 右: 持ち方が傾いても、横向きでも、持っている人から見た右
    const side = cross(up, [0, 0, 1]),
      flat = up[2] * up[2];
    const right = unit([1 - up[0] * up[0], -up[0] * up[1], -up[0] * up[2]].map((n, i) => n * flat + side[i]));
    if (!right) return null;
    const near = cross(right, up);

    rest = Math.hypot(...a) < REST ? rest + dt : 0;
    const keep = Math.exp(-dt / (rest > REST_TIME ? SETTLE : FORGET));
    [right, up, near].forEach((axis, i) => { v[i] = (v[i] + dot(a, axis) * sign * dt) * keep; });

    const speed = Math.hypot(...v),
      strength = Math.min(1, Math.max(0, (speed - QUIET) / (FULL - QUIET)));
    const k = speed > 0 ? strength / speed : 0;

    const lean = Math.asin(limit(up[2])); // 立てて持つ = 0, 画面を上にして寝かせる = 90 度
    const rate = rateOf && [rateOf.alpha, rateOf.beta, rateOf.gamma].every((n) => Number.isFinite(n)) ? (rateOf as Turn) : null,
      pace = rate ? (Math.hypot(rate.alpha, rate.beta, rate.gamma) * Math.PI) / 180 : 0;
    still = strength > 0 || pace > SPIN_WAKE ? 0 : still + dt;
    const awake = still < GLOW;
    neutral ??= lean;
    // lean は 90 度で折り返すので、寝かせた先まで倒すと、手前へ戻ってしまう。上の端が下を向いたら、90 度の先まで数える(横向きに持っても、とびとびにならない)
    const over = Math.min(1, Math.max(0, -up[1] / (Math.hypot(up[0], up[1]) || 1))), tipped = lean + over * (Math.PI - 2 * lean);
    leaning = leaning === null ? tipped : leaning + (tipped - leaning) * (1 - Math.exp(-dt / AWAY_TIME));
    if (!awake) neutral += (lean - neutral) * (1 - Math.exp(-dt / 0.3)); // 振っていない間に、その人の持ち方を覚える
    let spin = [0, 0, 0];
    if (rate) {
      const ways = READINGS.map((way) => way(rate).map((n) => (n * Math.PI) / 180));
      if (upBefore) {
        const before = upBefore;
        const change = up.map((n, i) => (n - before[i]) / dt);
        ways.forEach((w, i) => { miss[i] = miss[i] * Math.exp(-dt / 5) + Math.hypot(...cross(w, up).map((n, j) => n + change[j])) * dt; });
      }
      const w = ways[miss.indexOf(Math.min(...miss))];
      // 右ひねり = 奥へ向かう軸と、下へ向かう軸のまわりの、右回り
      turned = Math.max(-TWIST, Math.min(TWIST, (turned - (dot(w, near) + dot(w, up)) * dt))) * Math.exp(-dt / UNTWIST);
      yaw = (yaw - dot(w, up) * dt) * Math.exp(-dt / UNTWIST);
      const much = Math.min(1, Math.max(0, (pace - SPIN_QUIET) / (SPIN_FULL - SPIN_QUIET)));
      if (awake && much > 0) spin = [near, right, up].map((axis) => limit((-dot(w, axis) / pace) * much));
    }
    upBefore = up;
    // 横のひねりを足してから、いつもの持ち方の傾きを引く
    const mix = (p: Vec, m: number, q: Vec, n: number) => p.map((k, i) => k * m + q[i] * n),
      toward = mix(right, Math.sin(yaw), near, Math.cos(yaw)),
      pose = [mix(right, Math.cos(yaw), near, -Math.sin(yaw)), mix(up, Math.cos(neutral), toward, -Math.sin(neutral)), mix(up, Math.sin(neutral), toward, Math.cos(neutral))];
    return {
      strength, x: v[0] * k, y: v[1] * k, z: v[2] * k,
      facing: facingOf(pose), roll: limit(-Math.asin(limit(up[0])) / ROLL), pitch: limit((lean - neutral) / PITCH), twist: limit(turned / TWIST), away: limit(((leaning - AWAY[0]) / (AWAY[1] - AWAY[0])) * 2 - 1),
      rollSpeed: spin[0], pitchSpeed: spin[1], twistSpeed: spin[2], awake, pose
    };
  }
  return { step, sign: () => sign };
}
