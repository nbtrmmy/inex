import assert from 'node:assert/strict';
import test from 'node:test';
import { EDGE, FAR_Q, FLOOR_Y, HORIZON, NEAR_Q, SWAY, WORLD_H, belowAt, distanceAt, distanceOf, footAt, lineAt, mirrorAt, rowOf, sizeAt } from '../client/display/world.ts';
import { AIM, FACE, FACE_TO, FAR_BIG, NEAR_BIG, facingAt, wayAt } from '../shared/voice-shape.ts';

test('a place on the ground and its height on the screen can be turned into each other', () => {
  assert.ok(Math.abs(footAt(1) - FLOOR_Y) < 1e-9);   // 線と声の面の足もとは、水面
  for (const q of [0.6, 1, 1.5, 3, 8]) {
    assert.ok(Math.abs(distanceAt(footAt(q), 0.1, 100) - q) < 1e-6);
    assert.ok(Math.abs(distanceOf(rowOf(q)) - q) < 1e-6);
  }
  assert.ok(Math.abs(rowOf(NEAR_Q)) < 1e-9 && Math.abs(rowOf(FAR_Q) - 1) < 1e-9);
  assert.ok(footAt(FAR_Q) < HORIZON);
});

test('the voice wave goes into the back without losing its shape: length and height shrink at the same rate', () => {
  for (const far of FAR_BIG) {
    const step = (k: number) => (wayAt(k + 0.01, far).gone - wayAt(k, far).gone) / wayAt(k + 0.005, far).big;
    const steps = [0, 0.25, 0.5, 0.75, 0.99].map(step);
    assert.ok(Math.max(...steps) < Math.min(...steps) * 1.01, steps.join(' '));
    assert.ok(Math.abs(wayAt(0, far).big - NEAR_BIG) < 1e-9 && Math.abs(wayAt(1, far).big - far) < 1e-9 && Math.abs(wayAt(1, far).gone - 1) < 1e-9);
  }
});

test('things under the water sway in long waves only, so a line never wriggles like a caterpillar', () => {
  for (const [, across, down] of [...SWAY.x, ...SWAY.y]) assert.ok((2 * Math.PI) / Math.hypot(across, down) > 2.5);
});

test('above the water a line runs into the back, under the water it goes straight down, and nothing jumps in between', () => {
  const top = (WORLD_H / 2) * EDGE, above = Array.from({ length: 200 }, (_, i) => FLOOR_Y + ((top - FLOOR_Y) * i) / 199);
  above.forEach((y, i) => {
    if (!i) return;
    assert.ok(lineAt(y) >= lineAt(above[i - 1]) && sizeAt(y) <= sizeAt(above[i - 1]) + 1e-9);   // 上へ行くほど遠く、小さい
    assert.ok(belowAt(y) <= y + 1e-9);   // 光は、いつも線より下
  });
  for (const y of [FLOOR_Y - 1.2, FLOOR_Y - 0.4, FLOOR_Y]) assert.ok(lineAt(y) === 1 && sizeAt(y) === sizeAt(FLOOR_Y));   // 水の中では、遠さは変わらない
  assert.ok(Math.abs(lineAt(FLOOR_Y + 0.01) - 1) < 0.01 && Math.abs(belowAt(FLOOR_Y + 0.01) - FLOOR_Y) < 0.02 && Math.abs(mirrorAt(FLOOR_Y) - FLOOR_Y) < 1e-9);
  // 線と光の間は、手前で広く、奥へ行くほど閉じる
  const gap = (y: number) => y - belowAt(y);
  assert.ok(gap(-1.2) > 0.8 && gap(1) < gap(-1.2) * 0.65 && gap(2.6) < gap(1) * 0.6, [gap(-1.2), gap(1), gap(2.6)].join(' '));
});

test('the voice wave crosses most of the screen seen from the side, then turns into the back', () => {
  for (const far of FAR_BIG) {
    const half = wayAt(0.5, far), across = half.gone * (0.52 + Math.min(...AIM));
    assert.ok(half.big > 0.9 && across > 0.4, [half.big, across].join(' '));   // 道のりの半分までは、大きいまま横切る
    assert.ok(wayAt(1, far).big < half.big * 0.55);   // そのあと、はっきり奥へ
  }
  assert.ok(Math.min(...AIM) > 0.25);
});

test('only the near part of the voice gets thicker; the far part keeps its proportions', () => {
  assert.ok(facingAt(0) === 1 && facingAt(FACE_TO[0]) === 1 && Math.min(...FACE) > 0 && Math.max(...FACE) < 0.6);
  for (const far of FAR_BIG) for (let k = 0; k <= 1; k += 0.05) {
    const { gone } = wayAt(k, far), turn = facingAt(gone);
    assert.ok(turn <= facingAt(wayAt(Math.max(0, k - 0.05), far).gone) + 1e-9);   // 奥へ行くほど、もとの向きに戻る
    if (gone >= FACE_TO[1]) assert.equal(turn, 0);
  }
});
