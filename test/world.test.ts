import assert from 'node:assert/strict';
import test from 'node:test';
import { FAR_Q, FLOOR_Y, HORIZON, NEAR_Q, distanceAt, distanceOf, footAt, rowOf } from '../client/display/world.ts';

test('a place on the ground and its height on the screen can be turned into each other', () => {
  assert.ok(Math.abs(footAt(1) - FLOOR_Y) < 1e-9);   // 線と声の面の足もとは、水面
  for (const q of [0.6, 1, 1.5, 3, 8]) {
    assert.ok(Math.abs(distanceAt(footAt(q), 0.1, 100) - q) < 1e-6);
    assert.ok(Math.abs(distanceOf(rowOf(q)) - q) < 1e-6);
  }
  assert.ok(Math.abs(rowOf(NEAR_Q)) < 1e-9 && Math.abs(rowOf(FAR_Q) - 1) < 1e-9);
  assert.ok(footAt(FAR_Q) < HORIZON);
});
