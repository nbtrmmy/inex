import test from 'node:test';
import assert from 'node:assert/strict';
import type { Voice } from '../shared/protocol.ts';
import { createVoiceGate } from '../client/input/voice-analysis.ts';

// 合成した音を、スマホと同じように 1/60 秒ごとに門へ通す。amp(t) は音の大きさ (rms, dB)
const SR = 48000, N = 2048, FRAME = 1000 / 60;
let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
type Sound = (t: number) => number;
const rms = (db: number) => 10 ** (db / 20);
const noise = (db: number): Sound => { const a = rms(db) * Math.sqrt(3); return () => random() * a; };
// 声: 倍音の多い音。f(t) = 高さ, db(t) = 大きさ
const voice = (f: number | Sound, db: number | Sound): Sound => {
  let phase = 0;
  const harmonics = [1, 0.7, 0.5, 0.35, 0.2], norm = Math.sqrt(harmonics.reduce((s, a) => s + a * a, 0) / 2);
  return t => {
    phase += (typeof f === 'function' ? f(t) : f) / SR;
    const level = typeof db === 'function' ? db(t) : db;
    return level < -90 ? 0 : rms(level) / norm * harmonics.reduce((s, a, h) => s + a * Math.sin(2 * Math.PI * phase * (h + 1) + h), 0);
  };
};
const mixed = (...sources: Sound[]): Sound => (t) => sources.reduce((s, f) => s + f(t), 0);
function listen(sound: Sound, seconds: number) {
  seed = 1;
  const all = new Float32Array(Math.round(seconds * SR) + N);
  for (let i = N; i < all.length; i++) all[i] = sound((i - N) / SR);
  const gate = createVoiceGate(), spectrum = new Float32Array(1024).fill(-60), sent: ({ ms: number } & Voice)[] = [];
  for (let ms = 0; ms < seconds * 1000; ms += FRAME) {
    const end = Math.floor(ms / 1000 * SR) + N;
    const out = gate.step(ms, all.subarray(end - N, end), spectrum, SR);
    if (out) sent.push({ ms, ...out });
  }
  return { sent, starts: sent.filter((d, i) => d.volume > 0 && !(sent[i - 1]?.volume > 0)).map(d => d.ms), stops: sent.filter(d => !d.volume).map(d => d.ms) };
}
const room = noise(-58);
const bursts = (every: number, decay: number, db: number): Sound => { const n = noise(db); return t => n(t) * Math.exp(-(t % every) / decay); };

const ignored: Record<string, Sound> = {
  'a quiet room': room,
  'a loud fan': noise(-34),
  'a low hum that is always there': mixed(room, voice(120, -42)),
  'a loud hum that slowly rises': mixed(room, voice(120, t => -60 + Math.min(28, t * 3.5))),
  'taps on the screen': mixed(room, bursts(0.35, 0.012, -14)),
  'low thuds': mixed(room, t => 0.25 * Math.sin(2 * Math.PI * 90 * (t % 0.5)) * Math.exp(-(t % 0.5) / 0.015)),
  'claps': mixed(room, bursts(0.6, 0.04, -12)),
  'typing': mixed(room, bursts(0.13, 0.008, -20)),
  'someone talking far away': mixed(room, voice(t => 160 + 30 * Math.sin(t * 5), t => (t % 0.5 < 0.35 ? -50 : -90))),
  'breath and hiss': mixed(room, bursts(1.5, 0.5, -20)),
};
for (const [name, sound] of Object.entries(ignored)) {
  test(`the phone ignores ${name}`, () => assert.deepEqual(listen(sound, 10).starts, []));
}

const from = (t0: number, db: number): Sound => (t) => (t >= t0 ? db : -100);
for (const [name, f, db] of [['a low voice', 105, -26], ['a high voice', 420, -26], ['a soft voice', 180, -33], ['a voice from arm\'s length', 180, -41], ['a loud voice', 200, -12]] as const) {
  test(`${name} starts quickly, once, and stops quickly`, () => {
    const { starts, stops } = listen(mixed(room, voice(f, t => (t >= 1 && t < 3 ? db : -100))), 4);
    assert.equal(starts.length, 1);
    assert.ok(starts[0] - 1000 < 110, `started after ${starts[0] - 1000} ms`);
    assert.equal(stops.length, 1);
    assert.ok(stops[0] - 3000 < 220, `stopped after ${stops[0] - 3000} ms`);
  });
}
test('hissing consonants stay inside one utterance', () => {
  const hiss = noise(-32), vowel = voice(t => 170 + 20 * Math.sin(t * 6), -24);
  const { starts, stops } = listen(t => room(t) + (t < 1 || t > 4 ? 0 : t % 0.5 < 0.18 ? hiss(t) : vowel(t)), 5);
  assert.equal(starts.length, 1);
  assert.equal(stops.length, 1);
});
test('a held note is not mistaken for background noise', () => {
  const { starts, stops } = listen(mixed(room, voice(220, from(1, -27))), 13);
  assert.equal(starts.length, 1);
  assert.deepEqual(stops, []);
});
test('a voice in a noisy room still ends', () => {
  const { starts, stops } = listen(mixed(noise(-42), voice(200, t => (t >= 5 && t < 7 ? -30 : -100))), 8);
  assert.equal(starts.length, 1);
  assert.ok(stops.length === 1 && stops[0] - 7000 < 220, `stopped at ${stops}`);
});
test('a voice is heard over steady noise', () => {
  assert.equal(listen(mixed(noise(-45), voice(200, from(3, -22))), 5).starts.length, 1);
});
