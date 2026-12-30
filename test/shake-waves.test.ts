import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createScene, named } from './scene.ts';

const toHalf = THREE.DataUtils.toHalfFloat;   // 地図は半精度の数で入っている(大小の順は同じ)

test('the front of a wave is uneven, differs on every swing, and still runs the way the phone turned', () => {
  // 右へ素早く回したあと、波頭がどの行で、どこまで進んだかを見る
  const flick = () => {
    const { experience: e, scene, tick } = createScene(1780);   // 本番と同じ、横長の画面
    const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
    const still = { strength: 0, x: 0, y: 0, z: 0, roll: 0, pitch: 0, twist: 0, pitchSpeed: 0, twistSpeed: 0 };
    for (let i = 0; i < 5; i++) { e.hearShake('a', undefined, { ...still, rollSpeed: 1 }); tick(); }
    const rows: number[] = [];
    let left = 0, right = 0;
    for (let y = 0; y < height; y++) {
      let best = 0, at = -1;
      for (let x = 0; x < width; x++) {
        const v = data[(y * width + x) * 4 + 3];
        if (v > best) { best = v; at = x; }
      }
      if (best > toHalf(0.15)) rows.push(at);
      if (at >= 0) at > width / 2 ? right++ : left++;
    }
    return { rows, left, right };
  };
  const a = flick(), b = flick();
  assert.ok(a.right > a.left * 3 && b.right > b.left * 3, JSON.stringify([a, b]));
  assert.notDeepEqual(a.rows, b.rows);
  // きれいな円なら、隣の行との差は少しずつしか変わらない。乱れていれば、行ったり来たりする
  const turns = ({ rows }: { rows: number[] }) => rows.slice(2).filter((x, i) => (x - rows[i + 1]) * (rows[i + 1] - rows[i]) < 0).length;
  assert.ok(turns(a) + turns(b) >= 3, `${a.rows} / ${b.rows}`);
});

test('a wave starts at once, and constant shaking sends out only some big waves', () => {
  const { experience: e, scene, tick } = createScene();
  const { data } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  const top = () => { let best = 0; for (let i = 3; i < data.length; i += 4) best = Math.max(best, data[i]); return best; };
  const turn = (rollSpeed: number) => { e.hearShake('a', undefined, { strength: 0, x: 0, y: 0, z: 0, roll: 0, pitch: 0, twist: 0, rollSpeed, pitchSpeed: 0, twistSpeed: 0 }); tick(); };
  for (let i = 0; i < 3; i++) turn(1);   // 0.1 秒
  assert.ok(top() > toHalf(0.3));
  // 0.2 秒ごとに折り返して 4 秒。大きな波が生まれるたびに、中心の近くが高くなる
  const wave = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image, near: number[] = [];
  for (let n = 0; n < 120; n++) {
    turn(Math.sin((n / 6) * Math.PI));
    let sum = 0;
    for (let y = 0; y < wave.height; y++) for (let x = 0; x < wave.width; x++) sum += THREE.DataUtils.fromHalfFloat(data[(y * wave.width + x) * 4 + 3]);
    near.push(sum);
  }
  // 全体の量が、はっきり増え始めた回数 = 大きな波の数(折り返しは 20 回)
  const peak = Math.max(...near);
  let births = 0, low = near[0], rising = false;
  for (const v of near) {
    if (!rising && v > low + peak * 0.2) { births++; rising = true; low = v; }
    else if (rising && v < low - peak * 0.1) { rising = false; low = v; }
    low = rising ? Math.max(low, v) : Math.min(low, v);
  }
  assert.ok(births >= 4 && births <= 10, `${births} big waves in 20 swings`);
});

test('a wave is already running outside the mountain while the mountain is still rising', () => {
  const { experience: e, scene, tick } = createScene();
  const { data, width } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  e.hearDraw('a', 0, { type: 'start', x: 0.5, y: 0.5 });   // 場所を決めるため、画面の真ん中で描きながら振る
  for (let i = 0; i < 4; i++) { e.hearShake('a', undefined, { strength: 0.9, x: 0.9, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 }); tick(); }   // 0.13 秒
  let outside = 0;
  for (let i = 0; i < data.length; i += 4) {
    const x = Math.abs(((((i / 4) % width) + 0.5) / width - 0.5) * 5 * 1.1);   // この擬似画面の横幅は 5
    if (x > 2.3) outside = Math.max(outside, Math.abs(THREE.DataUtils.fromHalfFloat(data[i + 1])));
  }
  assert.ok(outside > 0.1, `wave height outside: ${outside}`);
});

test('a wave stays where it was born while the mountain follows the phone angle', () => {
  const { experience: e, scene, tick } = createScene(1780);
  const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  const send = (x: number, roll: number) => { e.hearShake('a', undefined, { strength: Math.abs(x), x, y: 0, z: 0, roll, pitch: 0, twist: 0 }); tick(); };
  // 山の重心。傾けると、持ち上がる側(動く向きと反対)が高くなるので、山が動いた分より、少し小さく出る
  const top = () => { let sum = 0, all = 0; for (let i = 0; i < data.length; i += 4) { const v = THREE.DataUtils.fromHalfFloat(data[i]); sum += v * ((i / 4) % width); all += v; } return sum / all; };
  // 波の中心 = 左右の先端の真ん中
  const middle = () => {
    let from = width, to = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (Math.abs(THREE.DataUtils.fromHalfFloat(data[(y * width + x) * 4 + 1])) > 0.02) { from = Math.min(from, x); to = Math.max(to, x); }
    return (from + to) / 2;
  };
  send(0.9, 0); send(0.9, 0);
  const peak = top(), wave = middle();
  for (let i = 0; i < 3; i++) {   // 傾けると、山だけが動く
    send(0.9, 0.6);
    assert.ok(Math.abs(middle() - wave) <= width * 0.08, `wave slid from ${wave} to ${middle()}`);
  }
  assert.ok(top() > peak + width * 0.04, `mountain stayed at ${top()} (was ${peak})`);
});

test('a wave runs on past both sides of the screen', () => {
  const { experience: e, scene, tick } = createScene(1780);
  const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  let left = 0, right = 0;
  for (let i = 0; i < 60; i++) {
    const x = i < 4 ? 0.9 : 0;
    e.hearShake('a', undefined, { strength: x, x, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 });
    tick();
    for (let y = 0; y < height; y++) {
      left = Math.max(left, Math.abs(THREE.DataUtils.fromHalfFloat(data[(y * width + 10) * 4 + 1])));   // 地図は画面より 1 割広い
      right = Math.max(right, Math.abs(THREE.DataUtils.fromHalfFloat(data[(y * width + width - 11) * 4 + 1])));
    }
  }
  assert.ok(left > 0.1 && right > 0.1, `${left} / ${right}`);
});

test('a strong swing throws grains off the front of the wave, a weak one hardly any', () => {
  const thrown = (power: number) => {
    const { experience: e, tick } = createScene();
    for (let i = 0; i < 4; i++) { e.hearShake('a', undefined, { strength: power, x: power, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 }); tick(); }
    return e.stats().grains;
  };
  const strong = thrown(1), weak = thrown(0.2);
  assert.ok(strong > 500 && weak < strong * 0.2, `${strong} / ${weak}`);
});

test('thrown grains travel outward with the wave, in the color of the person who shakes', () => {
  const { experience: e, scene, tick } = createScene(1780);
  const [shake] = named(scene, 'shake');
  const { position, aLook } = shake.children[2].geometry.attributes;
  // 1 粒ずつ追う。山からは新しい粒が出続けるので、全体の真ん中を見ても、進んだかは分からない
  const where = () => {
    const out = new Map<number, number>();
    for (let i = 0; i < aLook.count; i++) if (aLook.array[i * 3] > 0) out.set(i, position.array[i * 3] / (1 + position.array[i * 3 + 1] / 12));
    return out;
  };
  const median = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  e.hearDraw('a', 0.6, { type: 'start', x: 0.5, y: 0.5 });   // 場所を決めるため、画面の真ん中で描きながら振る
  let last: Map<number, number> | null = null;
  const steps: number[] = [];
  for (let n = 0; n < 16; n++) {
    const x = n < 4 ? 0.9 : 0;
    e.hearShake('a', 0.6, { strength: x, x, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 });
    tick();
    if (n % 4 !== 3) continue;
    const now = where();
    // 右側にいる粒が、次に見たときまでに、どれだけ右へ進んだか
    if (last) steps.push(median([...now].filter(([i]) => (last!.get(i) ?? 0) > 1).map(([i, at]) => at - last!.get(i)!)));
    last = now;
  }
  assert.ok(steps.length === 3 && steps.every(step => step > 0.5), steps.join(' '));   // 止まらずに外へ進み続ける
  const tones = new Set();
  for (let i = 0; i < aLook.count; i++) if (aLook.array[i * 3] > 0) tones.add(aLook.array[i * 3 + 2]);
  assert.deepEqual([...tones], [1 + Math.round(0.6 * 254)]);
});

test('thrown grains do not follow the mountain when the phone tilts after a swing', () => {
  // 振ったあと、逆の向きへ傾けて、飛んでいる粒の真ん中を比べる
  const once = (roll: number) => {
    const { experience: e, scene, tick } = createScene(1780);
    const { position, aLook } = named(scene, 'shake')[0].children[2].geometry.attributes;
    e.hearDraw('a', undefined, { type: 'start', x: 0.5, y: 0.5 });   // 場所を、画面の真ん中に決める
    for (let n = 0; n < 14; n++) { e.hearShake('a', undefined, { strength: n < 5 ? 0.9 : 0, x: n < 5 ? 0.9 : 0, y: 0, z: 0, roll: n < 5 ? 0 : roll, pitch: 0, twist: 0 }); tick(); }
    const out: number[] = [];
    for (let i = 0; i < aLook.count; i++) if (aLook.array[i * 3] > 0) out.push(position.array[i * 3] / (1 + position.array[i * 3 + 1] / 12));
    return out.sort((a, b) => a - b)[Math.floor(out.length / 2)];
  };
  const middle = (roll: number) => (once(roll) + once(roll) + once(roll) + once(roll)) / 4; // 飛び方は毎回違うので、ならす
  const left = middle(-1), right = middle(1);   // 山は、左右で約 11 離れる
  assert.ok(Math.abs(right - left) < 3, `${left} / ${right}`);
});

test('a gentle shake raises the mountain but sends out no wave', () => {
  const high = (power: number) => {
    const { experience: e, scene, tick } = createScene();
    const { data } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
    let mountain = 0, wave = 0;
    for (let n = 0; n < 24; n++) {
      e.hearShake('a', undefined, { strength: power, x: power * Math.cos(n * 0.9), y: power * Math.sin(n * 0.6), z: 0, roll: 0, pitch: 0, twist: 0 });
      tick();
      for (let i = 0; i < data.length; i += 4) { mountain = Math.max(mountain, THREE.DataUtils.fromHalfFloat(data[i])); wave = Math.max(wave, Math.abs(THREE.DataUtils.fromHalfFloat(data[i + 1]))); }
    }
    return { mountain, wave };
  };
  const soft = high(0.18), hard = high(0.9);
  assert.ok(soft.mountain > 0.05 && soft.wave < 0.02 && hard.wave > 0.2, JSON.stringify({ soft, hard }));
});
