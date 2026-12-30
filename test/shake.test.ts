import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import type { Shake } from '../shared/protocol.ts';
import { createScene, named } from './scene.ts';
import { distanceOf } from '../client/display/world.ts';

const toHalf = THREE.DataUtils.toHalfFloat;   // 地図は半精度の数で入っている(大小の順は同じ)

test('a shake raises the ground, tilting moves it only after a shake, and it sinks after the hand stops', () => {
  const { experience: e, scene, tick } = createScene(1780);   // 本番と同じ横長の画面。細いと、山が動ける幅がない
  for (let i = 0; i < 6; i++) tick();
  const [shake] = named(scene, 'shake');
  const { data, width } = shake.children[1].material.uniforms.uMap.value.image;
  const top = () => { let best = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > data[best]) best = i; return { height: data[best], x: (best / 4) % width }; };
  assert.equal(shake.visible, true);   // 大地は、いつもある
  e.hearShake('a', undefined, { strength: 0.5 } as Shake);   // 向きの分からない振りでは、隆起しない
  e.hearShake('a', undefined, { strength: 0, x: 0, y: 0, z: 0, roll: 1, pitch: 0, twist: 1 });   // 傾けただけでは、隆起しない
  tick();
  assert.equal(top().height, 0);
  assert.equal(e.stats().shakes, 0);
  const lean = (strength: number, roll: number) => { for (let i = 0; i < 20; i++) { e.hearShake('a', undefined, { strength, x: strength, y: 0, z: 0, roll, pitch: 0, twist: 0 }); tick(); } return top(); };
  const middle = lean(0.8, 0), right = lean(0.8, 1), left = lean(0, -1);   // 手を止めても、傾けた先へ山が動く
  assert.ok(middle.height > 0 && left.height > 0);
  assert.ok(left.x < middle.x && middle.x < right.x, JSON.stringify([left, middle, right]));
  e.hearShake('b', undefined, { strength: 0.8, x: 0, y: -0.8, z: 0 });
  tick();
  assert.equal(e.stats().shakes, 2);
  e.leave('b');
  for (let i = 0; i < 160; i++) tick();
  assert.equal(top().height, 0);
  assert.equal(e.stats().shakes, 0);
});

test('every swing raises another landscape in another place, and a landscape is never replaced while it is raised', () => {
  for (const people of [1, 12]) {
    const { experience: e, scene, tick } = createScene();
    const { uPeaks, uSeeds } = named(scene, 'shake')[0].children[1].material.uniforms;
    const { data } = uPeaks.value.image;
    const look = () => {
      const high = [0, 0, 0], at = [0, 0, 0];
      for (let i = 0; i < data.length; i++) if (i % 4 < 3 && data[i] > high[i % 4]) { high[i % 4] = data[i]; at[i % 4] = i >> 2; }
      return { high, at };
    };
    const seeds = () => uSeeds.value.map((v: THREE.Vector2) => `${v.x},${v.y}`), resting = seeds()[3];
    const shapes = new Set(seeds().slice(0, 3) as string[]), places = new Set<number>();
    let before = { ...look(), seeds: seeds() };
    for (let n = 0; n < 90; n++) {   // 1 コマ 0.05 秒(experience が 1 コマを区切る長さ)、0.2 秒ごとに折り返す
      const way = (Math.floor(n / 8) * 1.1) + (n % 8 < 4 ? 0 : Math.PI), x = 0.8 * Math.cos(way), y = 0.8 * Math.sin(way);   // 往復するたびに、振る向きも少し変える
      for (let p = 0; p < people; p++) e.hearShake(`p${p}`, undefined, { strength: 0.8, x, y, z: 0, roll: 0, pitch: 0, twist: 0 });
      tick();
      const now = { ...look(), seeds: seeds() };
      for (let k = 0; k < 3; k++) if (now.seeds[k] !== before.seeds[k]) assert.ok(before.high[k] < toHalf(0.05), `landscape ${k} replaced at height ${before.high[k]}`);
      const top = now.high.indexOf(Math.max(...now.high));
      now.seeds.slice(0, 3).forEach((seed: string) => shapes.add(seed));
      places.add(now.at[top]);
      before = now;
    }
    assert.ok(shapes.size >= 5, `${people} people: ${shapes.size} landscapes`);
    if (people === 1) assert.ok(places.size >= 4, `${places.size} places`);
    assert.equal(seeds()[3], resting);   // 平らな大地の模様は、変わらない
  }
});

test('an upright phone raises the front mountains and a flat one the back, however many people shake', () => {
  for (const people of [1, 50]) {
    // 山の高さの真ん中が、地図のどの行にあるか(大きいほど奥)
    const row = (away: number) => {
      const { experience: e, scene, tick } = createScene(1780);
      for (let i = 0; i < 25; i++) {
        for (let p = 0; p < people; p++) e.hearShake(`p${p}`, undefined, { strength: 0.8, x: 0.8 * (i % 8 < 4 ? 1 : -1), y: 0, z: 0, roll: 0, pitch: 0, twist: 0, away });
        tick();
      }
      const { data, width } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
      let sum = 0, all = 0;
      for (let i = 0; i < data.length; i += 4) { const high = THREE.DataUtils.fromHalfFloat(data[i]); sum += Math.floor(i / 4 / width) * high; all += high; }
      return sum / all;
    };
    const [front, middle, back] = [-1, 0, 1].map(row);
    assert.ok(front < middle - 8 && middle < back - 8, `${people}: ${front} ${middle} ${back}`);
  }
});

test('tilting the phone sideways carries the mountain to the very edge of the screen, front and back', () => {
  for (const away of [-1, 0, 1])
    for (const side of [-1, 1]) {
      const { experience: e, scene, tick } = createScene(1780);
      for (let i = 0; i < 25; i++) { e.hearShake('a', undefined, { strength: 0.8, x: 0.8 * (i % 8 < 4 ? 1 : -1), y: 0, z: 0, roll: 0.85 * side, pitch: 0, twist: 0, away }); tick(); }
      const { data, width } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
      let best = 0, at = 0;
      for (let i = 0; i < data.length; i += 4) { const high = THREE.DataUtils.fromHalfFloat(data[i]); if (high > best) [best, at] = [high, (((i / 4) % width) + 0.5) / width - 0.5]; } // 地図の幅は、画面の 1.1 倍
      assert.ok(at * 1.1 * side > 0.33 && at * 1.1 * side < 0.5, `${away} ${side}: ${at * 1.1}`);
    }
});

test('tipping the phone away does not lift the ground in front of the back mountains', () => {
  const { experience: e, scene, tick } = createScene(1780);
  const { uTurn } = named(scene, 'shake')[0].children[1].material.uniforms;
  let most = 0;
  for (let i = 0; i < 40; i++) {
    const half = (0.6 * Math.min(1, i / 10)) as number;
    e.hearShake('a', undefined, { strength: 0.8, x: 0.8 * (i % 8 < 4 ? 1 : -1), y: 0, z: 0, roll: 0, pitch: 1, twist: 0, away: 1, facing: [-Math.sin(half), 0, 0, Math.cos(half)] });
    tick();
    const { data, width, height } = uTurn.value.image;
    for (let o = 0; o < (width * height * 4) / 2; o += 4) most = Math.max(most, THREE.DataUtils.fromHalfFloat(data[o + 2])); // 地図の手前半分の、持ち上がり
  }
  assert.ok(most < 1, `${most}`);
});

test('a phone tipped all the way back raises the very last ridge, against the sky', () => {
  const { experience: e, scene, tick } = createScene(1780);
  for (let i = 0; i < 25; i++) { e.hearShake('a', undefined, { strength: 0.8, x: 0.8 * (i % 8 < 4 ? 1 : -1), y: 0, z: 0, roll: 0, pitch: 0, twist: 0, away: 1 }); tick(); }
  const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  let best = 0, row = 0;
  for (let i = 0; i < data.length; i += 4) { const high = THREE.DataUtils.fromHalfFloat(data[i]); if (high > best) [best, row] = [high, Math.floor(i / 4 / width)]; }
  assert.ok(distanceOf((row + 0.5) / height) > 7, `${distanceOf((row + 0.5) / height)}`);
});
