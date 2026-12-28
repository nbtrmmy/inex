import assert from 'node:assert/strict';
import test from 'node:test';
import { createScene, named } from './scene.ts';

test('simultaneous participants keep separate brush strokes and clear only their own marks', () => {
  const { experience: e, scene, smoke, tick } = createScene();
  e.hearDraw('a', 0, { type: 'start', x: 0.1, y: 0.5 });
  e.hearDraw('b', 0.5, { type: 'start', x: 0.9, y: 0.5 });
  e.hearDraw('a', undefined, { type: 'move', x: 0.2, y: 0.5 });
  e.hearDraw('b', undefined, { type: 'move', x: 0.8, y: 0.5 });
  tick(); tick(); tick();
  const strokes = named(scene, 'stroke');
  assert.equal(strokes.length, 2);
  const [a, b] = strokes;
  assert.equal(a.userData.sourceId, 'a');
  const tintA = a.material.uniforms.uTint.value, tintB = b.material.uniforms.uTint.value;
  assert.ok(tintA.x > tintA.z && tintB.z > tintB.x);   // each line glows in its owner's hue
  assert.ok(a.geometry.drawRange.count > 0 && b.geometry.drawRange.count > 0);
  assert.ok(a.geometry.attributes.position.getX(0) < 0);
  assert.ok(b.geometry.attributes.position.getX(0) > 0);
  assert.ok(smoke.size === 2 && [...smoke.values()].every((n) => n > 100)); // それぞれの煙

  e.hearDraw('a', undefined, { type: 'clear' });
  assert.deepEqual(named(scene, 'stroke'), [b]);
  assert.equal(smoke.size, 1); // 消えるのは、自分の煙だけ

  // b keeps drawing after a cleared
  const before = b.geometry.drawRange.count;
  e.hearDraw('b', undefined, { type: 'move', x: 0.6, y: 0.5 });
  tick();
  assert.ok(b.geometry.drawRange.count > before);
  e.hearDraw('b', undefined, { type: 'end', x: 0.6, y: 0.5 });
  assert.equal(e.stats().strokes, 2);
});

test('the light of a line is closed round at its start and at its moving tip', () => {
  const { experience: e, scene, tick } = createScene();
  e.hearDraw('a', 0, { type: 'start', x: 0.1, y: 0.5 });
  for (let i = 1; i <= 8; i++) { e.hearDraw('a', undefined, { type: 'move', x: 0.1 + i * 0.09, y: 0.5 }); tick(); }
  const { geometry } = named(scene, 'stroke')[0];
  const cap = geometry.attributes.aCap, at = geometry.attributes.position;
  const last = geometry.drawRange.count / 6 * 2;   // 最後の点の、さらに先に足した頂点
  assert.equal(cap.getX(0), 1);
  assert.equal(cap.getX(last), 1);
  assert.equal(cap.getX(last - 2), 0);
  const width = Math.hypot(at.getX(last - 2) - at.getX(last - 1), at.getY(last - 2) - at.getY(last - 1)) / 2;
  const ahead = Math.hypot(at.getX(last) - at.getX(last - 2), at.getY(last) - at.getY(last - 2));
  assert.ok(width > 0 && Math.abs(ahead - width) < 1e-3, `${ahead} / ${width}`);   // 幅と同じだけ先へ = 丸い
  assert.ok(at.getX(last) > at.getX(last - 2));   // 進む向きへ
});

test('a line that is already being drawn appears on a screen opened later, and points sent together are all followed', () => {
  const { experience: e, scene, tick } = createScene();
  for (const x of [0.3, 0.5, 0.7]) e.hearDraw('a', 0.2, { type: 'move', x, y: 0.5 }); // start は届いていない
  assert.equal(named(scene, 'stroke').length, 1);
  for (let i = 0; i < 20; i++) tick();
  const { geometry } = named(scene, 'stroke')[0], at = geometry.attributes.position;
  const last = geometry.drawRange.count / 6 * 2 - 2;
  assert.ok(Math.abs(at.getX(last) - 0.2 * 5) < 0.3, `${at.getX(last)}`); // 最後の点まで来ている(画面の横幅は 5)
});
