import test from 'node:test';
import assert from 'node:assert/strict';
import { createSwing, type Hand } from '../client/input/motion.ts';

type Vec = number[];
type Hold = Record<'x' | 'y' | 'z', Vec>;
const dot = (a: Vec, b: Vec) => a.reduce((s, n, i) => s + n * b[i], 0);
// 持ち方: スマホの x(右の辺)・y(上の辺)・z(画面の表)が、持っている人から見て(右, 上, 手前)のどこを向くか
const lean = (a: number) => ({ x: [1, 0, 0], y: [0, Math.cos(a), -Math.sin(a)], z: [0, Math.sin(a), Math.cos(a)] });
const holds: Record<'upright' | 'tilted' | 'flat' | 'sideways', Hold> = { upright: lean(0), tilted: lean(0.8), flat: lean(Math.PI / 2), sideways: { x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] } };
// velocity(t) = 本当の手の速度(m/s)。端末が出す値にして渡し、読み取った動きを返す
function play(hold: Hold, velocity: (t: number) => Vec, secs: number, { iphone = false, free = true } = {}) {
  const swing = createSwing(), out: (Hand & { t: number })[] = [], dt = 1 / 60, s = iphone ? -1 : 1;
  const toDevice = (w: Vec) => { const [x, y, z] = [hold.x, hold.y, hold.z].map(axis => s * dot(w, axis)); return { x, y, z }; };
  for (let i = -30; i * dt < secs; i++) {
    const t = i * dt;
    const a = t < 0 ? [0, 0, 0] : velocity(t + dt).map((n, i) => (n - velocity(t)[i]) / dt);
    const r = swing.step(free ? toDevice(a) : null, toDevice([a[0], a[1] + 9.81, a[2]]), dt);
    if (r && t >= 0) out.push({ t, ...r });
  }
  return out;
}
const once = (dir: Vec) => (t: number) => dir.map(n => (t > 0 && t < 0.25 ? n * 2.4 * Math.sin((t / 0.25) * Math.PI) : 0)); // 0.25 秒のひと振り
const strongest = (out: (Hand & { t: number })[]) => out.reduce((a, b) => (b.strength > a.strength ? b : a));

for (const iphone of [false, true]) {
  for (const [name, hold] of Object.entries(holds)) {
    test(`a swing is read in the direction the hand moved (${iphone ? 'iPhone' : 'Android'}, ${name})`, () => {
      // 横向きのとき、見分けは使い始め(縦)に済んでいるはずなので、ここでは規格どおりの端末だけを見る
      if (name === 'sideways' && iphone) return;
      for (const dir of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0.7, 0.7, 0]]) {
        const out = play(hold, once(dir), 1, { iphone }), top = strongest(out);
        assert.ok(top.strength > 0.6, `strength ${top.strength}`);
        assert.ok(dot([top.x, top.y, top.z], dir) / top.strength > 0.97, `${dir} -> ${[top.x, top.y, top.z]}`);
        assert.ok(top.t < 0.2);
        // 止めたあとに、逆向きの振りが出ない
        for (const r of out) assert.ok(dot([r.x, r.y, r.z], dir) > -0.05, `rebound at ${r.t}`);
        assert.equal(out.at(-1)!.strength, 0);
      }
    });
  }
}

test('continuous shaking alternates, and still or walking hands stay silent', () => {
  const out = play(holds.tilted, t => [2 * Math.sin(t * Math.PI * 6), 0, 0], 2);
  const late = out.filter(r => r.t > 0.7);
  assert.ok(Math.max(...late.map(r => r.x)) > 0.5 && Math.min(...late.map(r => r.x)) < -0.5);
  const walk = play(holds.tilted, t => [0, 0.3 * Math.sin(t * Math.PI * 4), 0], 3);
  assert.ok(walk.every(r => r.strength === 0));
});

test('phones without gravity-free acceleration still give the right side', () => {
  const top = strongest(play(holds.tilted, once([1, 0, 0]), 0.3, { free: false }));
  assert.ok(top.x > 0.3 && Math.abs(top.y) < top.x);
});

// スマホを、本人から見た軸(右, 上, 手前)のまわりに、secs 秒かけて angle だけ回す。はじめに小さく振って、角度を伝え始める
function turn(axis: Vec, angle: number, { iphone = false, alongAxes = true, hold = holds.tilted, secs = 0.5 } = {}) {
  const swing = createSwing(), dt = 1 / 60, s = iphone ? -1 : 1, out: Hand[] = [];
  const cross = (a: Vec, b: Vec) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const rotate = (v: Vec, a: number) => { const c = Math.cos(a), k = cross(axis, v), d = dot(axis, v) * (1 - c); return v.map((n, i) => n * c + k[i] * Math.sin(a) + axis[i] * d); };
  for (let i = -30; i * dt < secs; i++) {
    const t = i * dt, at = Math.max(0, t) / secs * angle, axes = [hold.x, hold.y, hold.z].map(v => rotate(v, at));
    const kick = t < -0.1 && t > -0.2 ? 25 : t <= 0 && t >= -0.1 ? -20 : 0;
    const local = (w: Vec) => { const [x, y, z] = axes.map(v => s * dot(w, v)); return { x, y, z }; };
    const w = t >= 0 ? axes.map(v => dot(axis, v) * angle / secs * 180 / Math.PI) : [0, 0, 0];
    const rate = alongAxes ? { beta: w[0], gamma: w[1], alpha: w[2] } : { alpha: w[0], beta: w[1], gamma: w[2] };
    const r = swing.step(local([kick, 0, 0]), local([kick, 9.81, 0]), dt, rate);
    if (r) out.push(r);
  }
  return out.at(-1)!;
}
for (const iphone of [false, true]) for (const alongAxes of [true, false]) {
  test(`tilt and twist are read the right way round (${iphone ? 'iPhone' : 'Android'}, axis order ${alongAxes ? 'standard' : 'x y z'})`, () => {
    const o = { iphone, alongAxes }, close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.15, `${a} vs ${b}`);
    let r = turn([0, 0, 1], -0.5, o);   // 右の辺を下げる(本人から見て、右回り)
    assert.ok(r.awake && r.roll > 0.4 && r.twist > 0.25, JSON.stringify(r));
    r = turn([0, 0, 1], 0.5, o);
    assert.ok(r.roll < -0.4 && r.twist < -0.25, JSON.stringify(r));
    r = turn([1, 0, 0], -0.5, o);   // 上の辺を奥へ倒す
    assert.ok(r.pitch > 0.5, JSON.stringify(r)); close(r.roll, 0); close(r.twist, 0);
    r = turn([1, 0, 0], 0.5, o);
    assert.ok(r.pitch < -0.5, JSON.stringify(r));
  });
}
test('turning speed: fast turns are read by direction and speed, slow tilting gives none', () => {
  // 振らずに回すだけ。rate は度/秒、直立(右 = x, 上 = y, 手前 = z)
  const spin = (rate: { alpha: number; beta: number; gamma: number }, secs = 0.2) => {
    const swing = createSwing(), still = { x: 0, y: 0, z: 0 }, g = { x: 0, y: 9.81, z: 0 }, out: Hand[] = [];
    for (let i = 0; i < 30; i++) swing.step(still, g, 1 / 60, { alpha: 0, beta: 0, gamma: 0 });
    for (let i = 1; i <= secs * 60; i++) {
      const a = (-rate.beta * Math.PI / 180) * i / 60; // 前後に回した分だけ、重力の向きも変わる
      out.push(swing.step(still, { x: 0, y: 9.81 * Math.cos(a), z: 9.81 * Math.sin(a) }, 1 / 60, rate)!);
    }
    return out.at(-1)!;
  };
  const slow = spin({ alpha: 0, beta: 0, gamma: -50 }), mid = spin({ alpha: 0, beta: 0, gamma: -250 }), fast = spin({ alpha: 0, beta: 0, gamma: -600 });
  assert.ok(!slow.awake && slow.twistSpeed === 0);
  assert.ok(mid.awake && mid.twistSpeed > 0.2 && fast.twistSpeed > mid.twistSpeed + 0.3 && fast.twistSpeed <= 1, `${mid.twistSpeed} ${fast.twistSpeed}`);
  const away = spin({ alpha: 0, beta: -600, gamma: 0 }, 0.12);
  assert.ok(away.pitchSpeed > 0.9 && Math.abs(away.twistSpeed) < 0.05, JSON.stringify(away));
});
test('a phone without a gyroscope still gives the tilt, and an unshaken phone stays asleep', () => {
  const swing = createSwing();
  let r!: Hand;
  for (let i = 0; i < 60; i++) r = swing.step({ x: 0, y: 0, z: 0 }, { x: -4, y: 7, z: 5.5 }, 1 / 60, null)!;
  assert.ok(r.roll > 0.4 && r.twist === 0 && Math.abs(r.pitch) < 0.05 && !r.awake);
});

test('front or back is decided by gravity alone, not by how the phone was held before', () => {
  for (const iphone of [false, true]) {
    const at = (degrees: number) => play(lean((degrees * Math.PI) / 180), t => [2 * Math.sin(t * Math.PI * 6), 0, 0], 1, { iphone }).at(-1)!.away;
    // 先に傾けてから振っても、その角度のまま
    assert.ok(at(10) < -0.95 && at(62) > 0.95 && Math.abs(at(37.5)) < 0.05, `${at(10)} ${at(37.5)} ${at(62)}`);
    assert.ok(at(30) < at(37.5) && at(37.5) < at(50));
  }
});

test('tipping the phone past flat keeps it at the back', () => {
  for (const sign of [1, -1]) {
    const swing = createSwing();
    let r: Hand | null = null;
    for (let i = 0; i < 240; i++) {
      const degrees = 45 + Math.max(0, i - 30) * 0.6, a = (degrees * Math.PI) / 180; // 45 度から、ゆっくり 170 度まで
      r = swing.step({ x: 0, y: 0, z: 0 }, { x: 0, y: sign * 9.81 * Math.cos(a), z: sign * 9.81 * Math.sin(a) }, 1 / 60);
      if (degrees > 70) assert.ok(r!.away > 0.95, `${degrees}: ${r!.away}`);
    }
  }
});
