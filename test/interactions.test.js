import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { attachRelay } from '../server/relay.js';

function sceneHarness(innerWidth = 500) {
  let scene, loop;
  class Scene extends THREE.Scene { constructor() { super(); scene ??= this; } }
  class Renderer {
    domElement = {};
    setPixelRatio() {}
    setSize() {}
    setAnimationLoop(callback) { loop = callback; }
    render() {}
    getRenderTarget() { return null; }
    setRenderTarget() {}
    clear() {}
  }
  class Clock { elapsedTime = 0; getDelta() { this.elapsedTime += 0.1; return 0.1; } }
  const context = vm.createContext({
    THREE: { ...THREE, Scene, WebGLRenderer: Renderer, Clock },
    document: {
      body: { appendChild() {} },
      createElement: () => ({ getContext: () => ({ beginPath() {}, arc() {}, fill() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) }) })
    },
    devicePixelRatio: 1, innerWidth, innerHeight: 1000,
    location: { search: '' }, URLSearchParams,
    addEventListener() {}, performance, Math, Float32Array, Uint16Array,
    // GPU 依存のもの(ポストプロセスと GPU 流体)は、この擬似環境では何もしない代用品に置き換える
    EffectComposer: class { constructor() { this.passes = []; } addPass(p) { this.passes.push(p); } setSize() {} render() {} },
    RenderPass: class {}, OutputPass: class {}, UnrealBloomPass: class { constructor(_, strength) { this.strength = strength; } },
    createFluidField: () => ({ points: new THREE.Object3D(), update() {}, reset() {} }),
    createWake: () => ({ points: new THREE.Object3D(), update() {}, reset() {} })
  });
  // import 行はすべて外す。描く頭(head.js)は THREE だけで動くので、本物を同じ文脈に読み込む
  const strip = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export function/gm, 'function').replace(/^export const/gm, 'const');
  // 床(floor.js)も本物を読み込む(FLOOR_Y と createFloor は THREE だけで動く)
  const source = 'const { LIME, glowOf, toneOf, toneColors, toneTex } = (() => {\n' + strip('../client/shared/tones.js') + '\nreturn { LIME, glowOf, toneOf, toneColors, toneTex };\n})();\n'
    + strip('../client/shared/head.js') + '\n' + 'const { FLOOR_Y, createFloor } = (() => {\n' + strip('../client/shared/floor.js') + '\nreturn { FLOOR_Y, createFloor };\n})();\n'
    + 'const { createVoiceBurst } = (() => {\n' + strip('../client/shared/voice-burst.js') + '\nreturn { createVoiceBurst };\n})();\n' // 声の波も本物(シェーダーは実行されない)
    + 'const { createSpray, makeJets } = (() => {\n' + strip('../client/shared/shake-spray.js') + '\nreturn { createSpray, makeJets };\n})();\n'
    + 'const { createShakeField } = (() => {\n' + strip('../client/shared/shake-field.js') + '\nreturn { createShakeField };\n})();\n'
    + strip('../client/shared/experience.js');
  const experience = vm.runInContext(source + '\ncreateExperience()', context);
  return { experience, scene, tick: () => loop() };
}

const toHalf = THREE.DataUtils.toHalfFloat;   // 地図は半精度の数で入っている(大小の順は同じ)
const named = (scene, name) => scene.children.filter(object => object.name === name);

test('simultaneous participants keep separate brush strokes and clear only their own marks', () => {
  const { experience: e, scene, tick } = sceneHarness();
  e.receive('draw', { sourceId: 'a', type: 'start', x: 0.1, y: 0.5, hue: 0 });
  e.receive('draw', { sourceId: 'b', type: 'start', x: 0.9, y: 0.5, hue: 0.5 });
  e.receive('draw', { sourceId: 'a', type: 'move', x: 0.2, y: 0.5 });
  e.receive('draw', { sourceId: 'b', type: 'move', x: 0.8, y: 0.5 });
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
  const residueCount = () => named(scene, 'residue')[0].geometry.drawRange.count;
  const residueBefore = residueCount();
  assert.ok(residueBefore >= 2);

  e.receive('draw-clear', { sourceId: 'a' });
  assert.deepEqual(named(scene, 'stroke'), [b]);
  const residueAfter = residueCount();
  assert.ok(residueAfter > 0 && residueAfter < residueBefore);

  // b keeps drawing after a cleared
  const before = b.geometry.drawRange.count;
  e.receive('draw', { sourceId: 'b', type: 'move', x: 0.6, y: 0.5 });
  tick();
  assert.ok(b.geometry.drawRange.count > before);
  e.receive('draw', { sourceId: 'b', type: 'end', x: 0.6, y: 0.5 });
  e.receive('draw', { sourceId: 'b', type: 'move', x: 0.1, y: 0.1 });   // ignored after end
  assert.equal(e.stats().strokes, 2);
});

test('a voice is drawn only while it lasts; drawing is unaffected', () => {
  const { experience: e, scene, tick } = sceneHarness();
  const square = Array.from({ length: 32 }, (_, i) => (i % 8 < 4 ? 1 : -1));
  const say = () => e.receive('voice', { sourceId: 'a', hue: 0, volume: 0.8, pitch: 0.5, clarity: 0.9, brightness: 0.5, wave: square });
  for (let i = 0; i < 6; i++) tick();
  const [voice] = named(scene, 'voice');
  assert.equal(voice.visible, false);              // 声がなければ、何も描かない
  e.receive('draw', { sourceId: 'a', type: 'start', x: 0.2, y: 0.5, hue: 0 });
  e.receive('draw', { sourceId: 'a', type: 'end', x: 0.2, y: 0.5 });
  tick();
  assert.equal(voice.visible, false);
  for (let i = 0; i < 8; i++) { say(); tick(); }
  e.receive('voice', { sourceId: 'c', volume: 0.5 });   // 大きさだけの声も受け付ける
  tick();
  assert.equal(voice.visible, true);
  assert.equal(named(scene, 'glitch').length, 0);
  assert.equal(named(scene, 'stroke').length, 1);
  const table = voice.children[0].material.uniforms.uTable.value.image.data;
  assert.ok(table.every(Number.isFinite));
  e.receive('source-left', { sourceId: 'a' });
  e.receive('voice', { sourceId: 'c', volume: 0 });
  for (let i = 0; i < 40; i++) tick();
  assert.equal(voice.visible, false);              // 声が止まれば、消える
});

test('a shake raises the ground, tilting moves it only after a shake, and it sinks after the hand stops', () => {
  const { experience: e, scene, tick } = sceneHarness();
  for (let i = 0; i < 6; i++) tick();
  const [shake] = named(scene, 'shake');
  const { data, width } = shake.children[1].material.uniforms.uMap.value.image;
  const top = () => { let best = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > data[best]) best = i; return { height: data[best], x: (best / 4) % width }; };
  assert.equal(shake.visible, true);   // 大地は、いつもある
  e.receive('shake', { sourceId: 'a', strength: 0.5 });   // 向きの分からない振りでは、隆起しない
  e.receive('shake', { sourceId: 'a', strength: 0, x: 0, y: 0, z: 0, roll: 1, pitch: 0, twist: 1 });   // 傾けただけでは、隆起しない
  tick();
  assert.equal(top().height, 0);
  assert.equal(e.stats().shakes, 0);
  const lean = (strength, roll) => { for (let i = 0; i < 20; i++) { e.receive('shake', { sourceId: 'a', strength, x: strength, y: 0, z: 0, roll, pitch: 0, twist: 0 }); tick(); } return top(); };
  const middle = lean(0.8, 0), right = lean(0.8, 1), left = lean(0, -1);   // 手を止めても、傾けた先へ山が動く
  assert.ok(middle.height > 0 && left.height > 0);
  assert.ok(left.x < middle.x && middle.x < right.x, JSON.stringify([left, middle, right]));
  e.receive('shake', { sourceId: 'b', strength: 0.8, x: 0, y: -0.8, z: 0 });
  tick();
  assert.equal(e.stats().shakes, 2);
  e.receive('source-left', { sourceId: 'b' });
  for (let i = 0; i < 160; i++) tick();
  assert.equal(top().height, 0);
  assert.equal(e.stats().shakes, 0);
});

test('every swing raises another landscape in another place, and a landscape is never replaced while it is raised', () => {
  for (const people of [1, 12]) {
    const { experience: e, scene, tick } = sceneHarness();
    const { uPeaks, uSeeds } = named(scene, 'shake')[0].children[1].material.uniforms;
    const { data, width } = uPeaks.value.image;
    const look = () => {
      const high = [0, 0, 0], at = [0, 0, 0];
      for (let i = 0; i < data.length; i++) if (i % 4 < 3 && data[i] > high[i % 4]) { high[i % 4] = data[i]; at[i % 4] = (i >> 2) % width; }
      return { high, at };
    };
    const seeds = () => uSeeds.value.map(v => `${v.x},${v.y}`), resting = seeds()[3];
    const shapes = new Set(seeds().slice(0, 3)), places = new Set();
    let before = { ...look(), seeds: seeds() };
    for (let n = 0; n < 90; n++) {   // 1 コマ 0.05 秒(experience が 1 コマを区切る長さ)、0.2 秒ごとに折り返す
      const x = n % 8 < 4 ? 0.8 : -0.8;
      for (let p = 0; p < people; p++) e.receive('shake', { sourceId: `p${p}`, strength: 0.8, x, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 });
      tick();
      const now = { ...look(), seeds: seeds() };
      for (let k = 0; k < 3; k++) if (now.seeds[k] !== before.seeds[k]) assert.ok(before.high[k] < toHalf(0.05), `landscape ${k} replaced at height ${before.high[k]}`);
      const top = now.high.indexOf(Math.max(...now.high));
      now.seeds.slice(0, 3).forEach(seed => shapes.add(seed));
      places.add(now.at[top]);
      before = now;
    }
    assert.ok(shapes.size >= 5, `${people} people: ${shapes.size} landscapes`);
    if (people === 1) assert.ok(places.size >= 4, `${places.size} places`);
    assert.equal(seeds()[3], resting);   // 平らな大地の模様は、変わらない
  }
});

test('the front of a wave is uneven, differs on every swing, and still runs the way the phone turned', () => {
  // 右へ素早く回したあと、波頭がどの行で、どこまで進んだかを見る
  const flick = () => {
    const { experience: e, scene, tick } = sceneHarness(1780);   // 本番と同じ、横長の画面
    const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
    const still = { sourceId: 'a', strength: 0, x: 0, y: 0, z: 0, roll: 0, pitch: 0, twist: 0, pitchSpeed: 0, twistSpeed: 0 };
    for (let i = 0; i < 5; i++) { e.receive('shake', { ...still, rollSpeed: 1 }); tick(); }
    const rows = [];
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
  const turns = ({ rows }) => rows.slice(2).filter((x, i) => (x - rows[i + 1]) * (rows[i + 1] - rows[i]) < 0).length;
  assert.ok(turns(a) + turns(b) >= 3, `${a.rows} / ${b.rows}`);
});

test('a wave starts at once, and constant shaking sends out only some big waves', () => {
  const { experience: e, scene, tick } = sceneHarness();
  const { data } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  const top = () => { let best = 0; for (let i = 3; i < data.length; i += 4) best = Math.max(best, data[i]); return best; };
  const turn = rollSpeed => { e.receive('shake', { sourceId: 'a', strength: 0, x: 0, y: 0, z: 0, roll: 0, pitch: 0, twist: 0, rollSpeed, pitchSpeed: 0, twistSpeed: 0 }); tick(); };
  for (let i = 0; i < 3; i++) turn(1);   // 0.1 秒
  assert.ok(top() > toHalf(0.3));
  // 0.2 秒ごとに折り返して 4 秒。大きな波が生まれるたびに、中心の近くが高くなる
  const wave = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image, near = [];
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
  const { experience: e, scene, tick } = sceneHarness();
  const { data, width } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  const middle = { sourceId: 'a', type: 'start', x: 0.5, y: 0.5, hue: 0 };   // 場所を決めるため、画面の真ん中で描きながら振る
  e.receive('draw', middle);
  for (let i = 0; i < 4; i++) { e.receive('shake', { sourceId: 'a', strength: 0.9, x: 0.9, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 }); tick(); }   // 0.13 秒
  let outside = 0;
  for (let i = 0; i < data.length; i += 4) {
    const x = Math.abs(((((i / 4) % width) + 0.5) / width - 0.5) * 5 * 1.1);   // この擬似画面の横幅は 5
    if (x > 2.3) outside = Math.max(outside, Math.abs(THREE.DataUtils.fromHalfFloat(data[i + 1])));
  }
  assert.ok(outside > 0.1, `wave height outside: ${outside}`);
});

test('a wave stays where it was born while the mountain follows the phone angle', () => {
  const { experience: e, scene, tick } = sceneHarness(1780);
  const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  const send = (x, roll) => { e.receive('shake', { sourceId: 'a', strength: Math.abs(x), x, y: 0, z: 0, roll, pitch: 0, twist: 0 }); tick(); };
  // 山の重心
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
  assert.ok(top() > peak + width * 0.05, `mountain stayed at ${top()} (was ${peak})`);
});

test('a wave runs on past both sides of the screen', () => {
  const { experience: e, scene, tick } = sceneHarness(1780);
  const { data, width, height } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
  let left = 0, right = 0;
  for (let i = 0; i < 60; i++) {
    const x = i < 4 ? 0.9 : 0;
    e.receive('shake', { sourceId: 'a', strength: x, x, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 });
    tick();
    for (let y = 0; y < height; y++) {
      left = Math.max(left, Math.abs(THREE.DataUtils.fromHalfFloat(data[(y * width + 10) * 4 + 1])));   // 地図は画面より 1 割広い
      right = Math.max(right, Math.abs(THREE.DataUtils.fromHalfFloat(data[(y * width + width - 11) * 4 + 1])));
    }
  }
  assert.ok(left > 0.1 && right > 0.1, `${left} / ${right}`);
});

test('a strong swing throws grains off the front of the wave, a weak one hardly any', () => {
  const thrown = power => {
    const { experience: e, tick } = sceneHarness();
    for (let i = 0; i < 4; i++) { e.receive('shake', { sourceId: 'a', strength: power, x: power, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 }); tick(); }
    return e.stats().grains;
  };
  const strong = thrown(1), weak = thrown(0.2);
  assert.ok(strong > 500 && weak < strong * 0.2, `${strong} / ${weak}`);
});

test('thrown grains travel outward with the wave, in the color of the person who shakes', () => {
  const { experience: e, scene, tick } = sceneHarness(1780);
  const [shake] = named(scene, 'shake');
  const { position, aLook } = shake.children[2].geometry.attributes;
  // 1 粒ずつ追う。山からは新しい粒が出続けるので、全体の真ん中を見ても、進んだかは分からない
  const where = () => {
    const out = new Map();
    for (let i = 0; i < aLook.count; i++) if (aLook.array[i * 3] > 0) out.set(i, position.array[i * 3] / (1 + position.array[i * 3 + 1]));
    return out;
  };
  const median = list => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  e.receive('draw', { sourceId: 'a', type: 'start', x: 0.5, y: 0.5, hue: 0.6 });   // 場所を決めるため、画面の真ん中で描きながら振る
  let last = null;
  const steps = [];
  for (let n = 0; n < 16; n++) {
    const x = n < 4 ? 0.9 : 0;
    e.receive('shake', { sourceId: 'a', hue: 0.6, strength: x, x, y: 0, z: 0, roll: 0, pitch: 0, twist: 0 });
    tick();
    if (n % 4 !== 3) continue;
    const now = where();
    // 右側にいる粒が、次に見たときまでに、どれだけ右へ進んだか
    if (last) steps.push(median([...now].filter(([i]) => last.get(i) > 1).map(([i, at]) => at - last.get(i))));
    last = now;
  }
  assert.ok(steps.length === 3 && steps.every(step => step > 0.5), steps.join(' '));   // 止まらずに外へ進み続ける
  const tones = new Set();
  for (let i = 0; i < aLook.count; i++) if (aLook.array[i * 3] > 0) tones.add(aLook.array[i * 3 + 2]);
  assert.deepEqual([...tones], [1 + Math.round(0.6 * 254)]);
});

test('thrown grains do not follow the mountain when the phone tilts after a swing', () => {
  // 振ったあと、逆の向きへ傾けて、飛んでいる粒の真ん中を比べる
  const once = roll => {
    const { experience: e, scene, tick } = sceneHarness(1780);
    const { position, aLook } = named(scene, 'shake')[0].children[2].geometry.attributes;
    e.receive('draw', { sourceId: 'a', type: 'start', x: 0.5, y: 0.5 });   // 場所を、画面の真ん中に決める
    for (let n = 0; n < 14; n++) { e.receive('shake', { sourceId: 'a', strength: n < 5 ? 0.9 : 0, x: n < 5 ? 0.9 : 0, y: 0, z: 0, roll: n < 5 ? 0 : roll, pitch: 0, twist: 0 }); tick(); }
    const out = [];
    for (let i = 0; i < aLook.count; i++) if (aLook.array[i * 3] > 0) out.push(position.array[i * 3] / (1 + position.array[i * 3 + 1]));
    return out.sort((a, b) => a - b)[Math.floor(out.length / 2)];
  };
  const middle = roll => (once(roll) + once(roll) + once(roll) + once(roll)) / 4; // 飛び方は毎回違うので、ならす
  const left = middle(-1), right = middle(1);   // 山は、左右で約 11 離れる
  assert.ok(Math.abs(right - left) < 3, `${left} / ${right}`);
});

test('a gentle shake raises the mountain but sends out no wave', () => {
  const high = power => {
    const { experience: e, scene, tick } = sceneHarness();
    const { data } = named(scene, 'shake')[0].children[1].material.uniforms.uMap.value.image;
    let mountain = 0, wave = 0;
    for (let n = 0; n < 24; n++) {
      e.receive('shake', { sourceId: 'a', strength: power, x: power * Math.cos(n * 0.9), y: power * Math.sin(n * 0.6), z: 0, roll: 0, pitch: 0, twist: 0 });
      tick();
      for (let i = 0; i < data.length; i += 4) { mountain = Math.max(mountain, THREE.DataUtils.fromHalfFloat(data[i])); wave = Math.max(wave, Math.abs(THREE.DataUtils.fromHalfFloat(data[i + 1]))); }
    }
    return { mountain, wave };
  };
  const soft = high(0.18), hard = high(0.9);
  assert.ok(soft.mountain > 0.05 && soft.wave < 0.02 && hard.wave > 0.2, JSON.stringify({ soft, hard }));
});

test('a voice that trails off ends at its loud size, but staying quiet makes the wave small', () => {
  const size = trail => {
    const { experience: e, scene, tick } = sceneHarness();
    const { data, width } = named(scene, 'voice')[0].children[0].material.uniforms.uTable.value.image;
    const info = width - 21, say = volume => { e.receive('voice', { sourceId: 'a', volume, pitch: 0.4, clarity: 1, brightness: 0.4 }); tick(); };
    let r = 0;
    for (let i = 0; i < 15; i++) say(0.8);
    while (!(data[(r * width + info) * 4 + 1] > 0)) r++;
    const loud = data[(r * width + info + 4) * 4];
    for (let i = 0; i < trail; i++) say(0.05);
    const quiet = data[(r * width + info + 4) * 4];
    e.receive('voice', { sourceId: 'a', volume: 0 });
    for (let i = 0; i < 4; i++) tick();
    return { loud, quiet, end: data[(r * width + info + 4) * 4], burst: data[(r * width + info + 20) * 4 + 1] };
  };
  const over = size(6), low = size(50);
  assert.ok(over.end > over.loud * 0.9 && over.burst > 0.5, JSON.stringify(over));
  assert.ok(low.quiet < low.loud * 0.6 && low.end < low.loud * 0.7, JSON.stringify(low));
});

test('a voice carries the color of the speaker, and its rim flows steadily while it lasts and slows down after', () => {
  const { experience: e, scene, tick } = sceneHarness();
  const { data, width } = named(scene, 'voice')[0].children[0].material.uniforms.uTable.value.image;
  const info = width - 21;   // 波そのものの情報 4 マス + ふるえ 16 マス + 縁の流れ 1 マス
  const row = () => { for (let r = 0; ; r++) if (data[(r * width + info) * 4 + 1] > 0) return r; };
  const flow = r => data[(r * width + info + 20) * 4];
  const steps = [];
  let r, last;
  for (let i = 0; i < 20; i++) {
    e.receive('voice', { sourceId: 'a', hue: 0.3, volume: 0.6, pitch: 0.4, clarity: 1, brightness: 0.4 });
    tick();
    if (i > 5) { r = row(); if (last !== undefined) steps.push(flow(r) - last); last = flow(r); }
  }
  assert.equal(data[(r * width + info + 2) * 4 + 3], 1 + Math.round(0.3 * 254));
  assert.ok(Math.min(...steps) > 0 && Math.max(...steps) < 2 * Math.min(...steps), steps.join(' '));   // 途切れず、急に跳ねない
  e.receive('voice', { sourceId: 'a', hue: 0.3, volume: 0 });
  let after;
  for (let i = 0; i < 6; i++) { last = flow(r); tick(); after = flow(r) - last; }
  assert.ok(after < steps.at(-1) * 0.6, `${after} / ${steps.at(-1)}`);
});

test('the light of a line is closed round at its start and at its moving tip', () => {
  const { experience: e, scene, tick } = sceneHarness();
  e.receive('draw', { sourceId: 'a', type: 'start', x: 0.1, y: 0.5, hue: 0 });
  for (let i = 1; i <= 8; i++) { e.receive('draw', { sourceId: 'a', type: 'move', x: 0.1 + i * 0.09, y: 0.5 }); tick(); }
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

test('relay identifies senders, preserves rapid start/end, rejects invalid input and targets displays only', () => {
  let connect;
  const sent = [], assigned = [];
  const io = { on(event, handler) { connect = handler; }, to(room) { return { emit(event, data) { sent.push({ room, event, data }); } }; } };
  attachRelay(io);
  function client(id) {
    const handlers = new Map();
    connect({ id, on(event, handler) { handlers.set(event, handler); }, join() {}, emit(event, data) { assigned.push({ id, event, data }); } });
    return (event, data) => handlers.get(event)(data);
  }
  const a = client('a'), b = client('b');
  a('draw', { type: 'start', x: 0, y: 0, sourceId: 'forged' });
  b('draw', { type: 'start', x: 1, y: 1 });
  a('draw', { type: 'end', x: 0, y: 0 });
  assert.equal(sent.length, 3);
  assert.equal(sent[0].data.sourceId, 'a');
  assert.equal(sent[1].data.sourceId, 'b');
  assert.deepEqual(assigned.map(m => m.event), ['assigned', 'assigned']);
  assert.notEqual(assigned[0].data.hue, assigned[1].data.hue);
  assert.equal(sent[0].data.hue, assigned[0].data.hue);
  assert.equal(sent[2].data.type, 'end');
  a('voice', { volume: 10 });
  a('voice', { volume: 0.5, wave: [1, 2] });                          // malformed waveform
  assert.equal(sent.length, 3);
  a('voice', { volume: 0.5, pitch: 0.4, clarity: 0.9, brightness: 0.3, wave: Array(32).fill(0.5), extra: 'x' });
  assert.deepEqual(Object.keys(sent.at(-1).data).sort(), ['brightness', 'clarity', 'hue', 'pitch', 'sourceId', 'volume', 'wave']);
  sent.pop();
  // 声が止まった知らせは、直前の声との間が短くても、必ず届く。続けて来た分は間引く
  a('voice', { volume: 0 });
  assert.equal(sent.at(-1).data.volume, 0);
  const stopped = sent.length;
  a('voice', { volume: 0 });
  assert.equal(sent.length, stopped);
  sent.pop();
  a('draw-clear');
  assert.equal(sent.at(-1).data.sourceId, 'a');
  b('disconnect');
  assert.equal(sent.at(-1).event, 'source-left');
  assert.ok(sent.every(message => message.room === 'displays'));
});

test('relay caps remote participants, exempts the host, and forwards only validated fields', () => {
  let connect;
  const sent = [], log = [];
  const io = { on(event, handler) { connect = handler; }, to() { return { emit(event, data) { sent.push({ event, data }); } }; } };
  attachRelay(io, { canDisplay: socket => socket.local, maxClients: 2 });
  function client(id, local = false) {
    const handlers = new Map();
    connect({ id, local, on(event, handler) { handlers.set(event, handler); }, join() {},
      emit(event) { log.push({ id, event }); }, disconnect() { log.push({ id, event: 'kicked' }); } });
    return (event, data) => handlers.get(event)?.(data);
  }
  const a = client('a'), b = client('b');
  client('c');                                   // over the cap
  assert.deepEqual(log.filter(m => m.id === 'c').map(m => m.event), ['full', 'kicked']);
  client('host', true);                          // the host Mac is never refused
  assert.ok(!log.some(m => m.id === 'host' && m.event === 'kicked'));
  a('disconnect');
  client('d');                                   // a seat freed up
  assert.ok(!log.some(m => m.id === 'd' && m.event === 'kicked'));
  b('draw', { type: 'start', x: 0.5, y: 0.5, junk: '<script>', hue: 99 });
  const draw = sent.find(m => m.event === 'draw').data;
  assert.deepEqual(Object.keys(draw).sort(), ['hue', 'sourceId', 'type', 'x', 'y']);
  assert.notEqual(draw.hue, 99);
});

test('input gives local feedback, sends connected events once, and never subscribes to others', () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      handlers: {}, classList: { add() {} },
      addEventListener(event, fn) { this.handlers[event] = fn; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
      setPointerCapture() {}
    });
    return elements.get(id);
  }
  const subscriptions = [], remote = [], local = [];
  const socket = { connected: true, on(event) { subscriptions.push(event); }, emit(...args) { remote.push(args); } };
  const context = vm.createContext({
    createPad: () => ({ canvas: element('canvas'), receive: (...args) => local.push(args), setColor: () => '' }),
    io: () => socket, document: { getElementById: element, addEventListener() {} },
    window: { isSecureContext: false, addEventListener() {} }, performance
  });
  const source = fs.readFileSync(new URL('../client/shared/input.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '');
  vm.runInContext(source, context);
  element('start').handlers.click();
  const canvas = element('canvas');
  canvas.handlers.pointerdown({ pointerId: 1, clientX: 20, clientY: 30 });
  canvas.handlers.pointerup({ type: 'pointerup', pointerId: 1, clientX: 25, clientY: 35 });
  assert.equal(local.length, 2);
  assert.equal(remote.length, 2);
  assert.equal(local[0][0], 'draw');
  assert.equal(remote[0][1].sourceId, undefined);
  assert.deepEqual(subscriptions, ['full', 'connect', 'disconnect', 'assigned']);   // only server notices and its own colour, never others' input
  socket.connected = false;
  canvas.handlers.pointerdown({ pointerId: 2, clientX: 40, clientY: 50 });
  assert.equal(local.length, 3);
  assert.equal(remote.length, 2);
});

test('relay delivers the newest voice when several arrive at once, and never after it has stopped', async () => {
  let connection;
  const handlers = {}, sent = [];
  attachRelay({ on: (_, cb) => { connection = cb; }, to: () => ({ emit: (event, data) => { if (event === 'voice') sent.push(data.volume); } }) });
  connection({ id: 'a', on: (event, cb) => { handlers[event] = cb; }, emit() {}, join() {} });
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (const volume of [0.1, 0.2, 0.9]) handlers.voice({ volume });
  assert.deepEqual(sent, [0.1]);
  await wait(60);
  assert.deepEqual(sent, [0.1, 0.9]);      // the one in between is skipped, the newest is not
  for (const volume of [0.3, 0.4, 0]) handlers.voice({ volume });
  await wait(60);
  assert.deepEqual(sent, [0.1, 0.9, 0.3, 0]); // nothing arrives after the stop
  for (const volume of [0.5, 0.6]) handlers.voice({ volume });
  const before = sent.length;
  handlers.disconnect();
  await wait(60);
  assert.equal(sent.length, before);
});

test('relay passes on how fast the phone turns, and rejects bad values', () => {
  let connection;
  const handlers = {}, sent = [];
  attachRelay({ on: (_, cb) => { connection = cb; }, to: () => ({ emit: (event, data) => { if (event === 'shake') sent.push(data); } }) });
  connection({ id: 'a', on: (event, cb) => { handlers[event] = cb; }, emit() {}, join() {} });
  const turn = { strength: 0, x: 0, y: 0, z: 0, roll: 0, pitch: 0, twist: 0, rollSpeed: 0.8, pitchSpeed: 0, twistSpeed: -0.2 };
  handlers.shake({ ...turn, rollSpeed: 1.5 });
  assert.equal(sent.length, 0);
  handlers.shake(turn);
  assert.deepEqual([sent[0].rollSpeed, sent[0].pitchSpeed, sent[0].twistSpeed], [0.8, 0, -0.2]);
});

test('relay passes on the direction of a shake, rejects bad values, and always delivers its end', async () => {
  let connection;
  const handlers = {}, sent = [];
  attachRelay({ on: (_, cb) => { connection = cb; }, to: () => ({ emit: (event, data) => { if (event === 'shake') sent.push(data); } }) });
  connection({ id: 'a', on: (event, cb) => { handlers[event] = cb; }, emit() {}, join() {} });
  handlers.shake({ strength: 0.5, x: 2, y: 0, z: 0 });
  handlers.shake({ strength: 0.5, x: '1', y: 0, z: 0 });
  assert.equal(sent.length, 0);
  handlers.shake({ strength: 0.5, x: -0.5, y: 0, z: 0, extra: 1 });
  assert.deepEqual(Object.keys(sent[0]).sort(), ['hue', 'sourceId', 'strength', 'x', 'y', 'z']);
  handlers.shake({ strength: 0.6, x: 0.6, y: 0, z: 0 });
  handlers.shake({ strength: 0, x: 0, y: 0, z: 0 });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(sent.map(d => d.strength), [0.5, 0]);   // nothing arrives after the end
});

test('relay keeps passing the phone angle after the hand stops, newest first, and always delivers the end', async () => {
  let connection;
  const handlers = {}, sent = [], wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  attachRelay({ on: (_, cb) => { connection = cb; }, to: () => ({ emit: (event, data) => { if (event === 'shake') sent.push(data); } }) });
  connection({ id: 'a', on: (event, cb) => { handlers[event] = cb; }, emit() {}, join() {} });
  const still = { strength: 0, x: 0, y: 0, z: 0 };
  handlers.shake({ ...still, roll: 2, pitch: 0, twist: 0 });
  assert.equal(sent.length, 0);
  handlers.shake({ ...still, roll: 0.1, pitch: 0, twist: 0 });
  handlers.shake({ ...still, roll: 0.2, pitch: 0, twist: 0 });
  handlers.shake({ ...still, roll: 0.3, pitch: 0.4, twist: -0.5 });
  await wait(60);
  assert.deepEqual(sent.map(d => d.roll), [0.1, 0.3]);
  assert.deepEqual([sent[1].pitch, sent[1].twist], [0.4, -0.5]);
  handlers.shake({ ...still, roll: 0.4, pitch: 0, twist: 0 });
  handlers.shake(still);
  await wait(60);
  assert.equal(sent.at(-1).roll, undefined);
});
