import assert from 'node:assert/strict';
import test from 'node:test';
import { createScene, named } from './scene.ts';

test('a voice is drawn only while it lasts; drawing is unaffected', () => {
  const { experience: e, scene, tick } = createScene();
  const square = Array.from({ length: 32 }, (_, i) => (i % 8 < 4 ? 1 : -1));
  const say = () => e.hearVoice('a', 0, { volume: 0.8, pitch: 0.5, clarity: 0.9, brightness: 0.5, wave: square });
  for (let i = 0; i < 6; i++) tick();
  const [voice] = named(scene, 'voice');
  assert.equal(voice.visible, false);              // 声がなければ、何も描かない
  e.hearDraw('a', 0, { type: 'start', x: 0.2, y: 0.5 });
  e.hearDraw('a', undefined, { type: 'end', x: 0.2, y: 0.5 });
  tick();
  assert.equal(voice.visible, false);
  for (let i = 0; i < 8; i++) { say(); tick(); }
  e.hearVoice('c', undefined, { volume: 0.5 });   // 大きさだけの声も受け付ける
  tick();
  assert.equal(voice.visible, true);
  assert.equal(named(scene, 'glitch').length, 0);
  assert.equal(named(scene, 'stroke').length, 1);
  const table = voice.children[0].material.uniforms.uTable.value.image.data;
  assert.ok(table.every(Number.isFinite));
  e.leave('a');
  e.hearVoice('c', undefined, { volume: 0 });
  for (let i = 0; i < 40; i++) tick();
  assert.equal(voice.visible, false);              // 声が止まれば、消える
});

test('a voice that trails off ends at its loud size, but staying quiet makes the wave small', () => {
  const size = (trail: number) => {
    const { experience: e, scene, tick } = createScene();
    const { data, width } = named(scene, 'voice')[0].children[0].material.uniforms.uTable.value.image;
    const info = width - 21, say = (volume: number) => { e.hearVoice('a', undefined, { volume, pitch: 0.4, clarity: 1, brightness: 0.4 }); tick(); };
    let r = 0;
    for (let i = 0; i < 15; i++) say(0.8);
    while (!(data[(r * width + info) * 4 + 1] > 0)) r++;
    const loud = data[(r * width + info + 4) * 4];
    for (let i = 0; i < trail; i++) say(0.05);
    const quiet = data[(r * width + info + 4) * 4];
    e.hearVoice('a', undefined, { volume: 0 });
    for (let i = 0; i < 4; i++) tick();
    return { loud, quiet, end: data[(r * width + info + 4) * 4], burst: data[(r * width + info + 20) * 4 + 1] };
  };
  const over = size(6), low = size(50);
  assert.ok(over.end > over.loud * 0.9 && over.burst > 0.5, JSON.stringify(over));
  assert.ok(low.quiet < low.loud * 0.6 && low.end < low.loud * 0.7, JSON.stringify(low));
});

test('a voice carries the color of the speaker, and its rim flows steadily while it lasts and slows down after', () => {
  const { experience: e, scene, tick } = createScene();
  const { data, width } = named(scene, 'voice')[0].children[0].material.uniforms.uTable.value.image;
  const info = width - 21;   // 波そのものの情報 4 マス + ふるえ 16 マス + 縁の流れ 1 マス
  const row = () => { let r = 0; while (!(data[(r * width + info) * 4 + 1] > 0)) r++; return r; };
  const flow = (r: number) => data[(r * width + info + 20) * 4];
  const steps: number[] = [];
  let r = 0, last: number | undefined;
  for (let i = 0; i < 20; i++) {
    e.hearVoice('a', 0.3, { volume: 0.6, pitch: 0.4, clarity: 1, brightness: 0.4 });
    tick();
    if (i > 5) { r = row(); if (last !== undefined) steps.push(flow(r) - last); last = flow(r); }
  }
  assert.equal(data[(r * width + info + 2) * 4 + 3], 1 + Math.round(0.3 * 254));
  assert.ok(Math.min(...steps) > 0 && Math.max(...steps) < 2 * Math.min(...steps), steps.join(' '));   // 途切れず、急に跳ねない
  e.hearVoice('a', 0.3, { volume: 0 });
  let after = 0;
  for (let i = 0; i < 6; i++) { last = flow(r); tick(); after = flow(r) - last!; }
  assert.ok(after < steps.at(-1)! * 0.6, `${after} / ${steps.at(-1)!}`);
});
