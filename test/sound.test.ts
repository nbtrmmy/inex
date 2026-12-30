import assert from 'node:assert/strict';
import test from 'node:test';
import { nextNote, RANGES } from '../client/display/ambient.ts';
import { createPool, createScatter, createSeats, crowdGain, noteHz, noteOf, partialsOf, whoseTurn } from '../client/display/sound.ts';

test('短い音は、間隔をあけて、決まった数までしか同時に鳴らない', () => {
  const pool = createPool(['a', 'b'], 1);
  assert.equal(pool.take(0, 0.1), 'a');
  assert.equal(pool.take(0, 0.1), null, '同じ瞬間には鳴らさない');
  assert.equal(pool.take(0.05, 0.1), null, '近すぎる');
  assert.equal(pool.take(0.2, 0.1), 'b');
  assert.equal(pool.take(0.4, 0.1), null, '全部鳴っている');
  assert.equal(pool.take(1, 0.1), 'a', '鳴り終わったら、また使える');
});

test('人数が増えるほど 1 つの音は弱くなり、0 にはならない', () => {
  assert.equal(crowdGain(0), 1);
  assert.equal(crowdGain(1), 1);
  assert.ok(crowdGain(10) < 1 && crowdGain(50) < crowdGain(10) && crowdGain(50) > 0.2);
});

test('粒の時刻は、いつも前へ進み、コマの中に収まり、だいたい頼んだ数になる', () => {
  const scatter = createScatter();
  let last = -1,
    count = 0;
  for (let i = 0; i < 600; i++) {
    const from = i / 60;
    for (const at of scatter.times(from, from + 1 / 60, 40)) {
      assert.ok(at > last && at >= from && at < from + 1 / 60);
      last = at;
      count++;
    }
  }
  assert.ok(count > 250 && count < 480, `${count}`);
  assert.deepEqual(scatter.times(20, 20.02, 0), []);
});

test('声が音の数より多くても、全員がどれかの音に入り、黙った人は抜ける', () => {
  const seat = createSeats<{ pitch: number }>(3, (a, b) => Math.abs(a.pitch - b.pitch)),
    voices = Array.from({ length: 10 }, (_, i) => ({ pitch: i / 9 }));
  assert.equal(seat(voices).flat().length, 10);
  assert.equal(new Set(seat(voices).flat()).size, 10);
  assert.deepEqual(seat(voices.slice(0, 1)).flat(), [voices[0]]);
  assert.deepEqual(seat([]).flat(), []);
});

test('同じ音にいる人は、全員が順番に鳴る', () => {
  const people = ['a', 'b', 'c'],
    heard = new Set(Array.from({ length: 60 }, (_, i) => whoseTurn(people, i / 20)));
  assert.deepEqual([...heard].sort(), people);
});

test('声の波形から、その声の倍音が分かる', () => {
  const wave = (...parts: number[]) => Array.from({ length: 16 }, (_, i) => parts.reduce((sum, a, h) => sum + a * Math.sin(((h + 1) * i * Math.PI) / 8 + h), 0)),
    near = (got: number[], want: number[]) => got.forEach((v, i) => assert.ok(Math.abs(v - (want[i] ?? 0)) < 1e-6, `${got}`));
  near(partialsOf(wave(1)), [1]);
  near(partialsOf(wave(3, 0, 4)), [0.6, 0, 0.8]);
  near(partialsOf(wave(0.3, 0, 0.4)), [0.6, 0, 0.8]); // 声の大きさは、音色に影響しない
  near(partialsOf(new Array(16).fill(0)), [1]);
});

test('声の響きは、音階の音だけになり、境目でふらつかない', () => {
  for (let hz = 80; hz < 1600; hz *= 1.03) assert.ok(Math.abs(Math.log2(noteHz(noteOf(hz)) / hz)) <= 0.13, `${hz}`);
  assert.ok(noteOf(400) > noteOf(200));
  const edge = Math.sqrt(noteHz(10) * noteHz(11));
  assert.equal(noteOf(edge * 1.005, 10), 10);
  assert.equal(noteOf(edge * 0.995, 11), 11);
  assert.equal(noteOf(noteHz(11), 10), 11);
});

test('環境音の和音は、範囲の中だけを動き、隣り合う音を同時に鳴らさず、止まったままにならない', () => {
  const notes: number[] = [];
  for (const range of RANGES) notes.push(nextNote(-1, notes, range));
  const moved = new Set<number>();
  for (let n = 0; n < 2000; n++) {
    const i = n % notes.length,
      was = notes[i];
    notes[i] = nextNote(was, notes.filter((_, other) => other !== i), RANGES[i]);
    if (notes[i] !== was) moved.add(i);
    notes.forEach((a, x) => {
      assert.ok(a >= RANGES[x][0] && a <= RANGES[x][1], `${notes}`);
      notes.slice(x + 1).forEach((b) => assert.ok(Math.abs(a - b) > 1, `${notes}`));
    });
  }
  assert.equal(moved.size, RANGES.length);
});
