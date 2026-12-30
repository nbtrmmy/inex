import assert from 'node:assert/strict';
import test from 'node:test';
import { FAR_Q, FLOOR_Y, HORIZON, NEAR_Q, SWAY, distanceAt, distanceOf, footAt, rowOf } from '../client/display/world.ts';
import { FAR_BIG, NEAR_BIG, wayAt } from '../shared/voice-shape.ts';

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
