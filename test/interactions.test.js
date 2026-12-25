import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { attachRelay } from '../server/relay.js';

function sceneHarness() {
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
    devicePixelRatio: 1, innerWidth: 500, innerHeight: 1000,
    location: { search: '' }, URLSearchParams,
    addEventListener() {}, performance, Math, Float32Array, Uint16Array,
    // GPU 依存のもの(ポストプロセスと GPU 流体)は、この擬似環境では何もしない代用品に置き換える
    EffectComposer: class { constructor() { this.passes = []; } addPass(p) { this.passes.push(p); } setSize() {} render() {} },
    RenderPass: class {}, OutputPass: class {}, UnrealBloomPass: class { constructor(_, strength) { this.strength = strength; } },
    createFluidField: () => ({ points: new THREE.Object3D(), update() {}, reset() {} }),
    createWake: () => ({ points: new THREE.Object3D(), update() {}, reset() {} })
  });
  // import 行はすべて外す。球(ball.js)は THREE だけで動くので、本物を同じ文脈に読み込む
  const strip = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export function/gm, 'function').replace(/^export const/gm, 'const');
  // 床(floor.js)も本物を読み込む(FLOOR_Y と createFloor は THREE だけで動く)
  const source = strip('../client/shared/ball.js') + '\n' + 'const { FLOOR_Y, createFloor } = (() => {\n' + strip('../client/shared/floor.js') + '\nreturn { FLOOR_Y, createFloor };\n})();\n'
    + 'const { createVoiceBurst } = (() => {\n' + strip('../client/shared/voice-burst.js') + '\nreturn { createVoiceBurst };\n})();\n' // 声の波も本物(シェーダーは実行されない)
    + 'const { createShakeField } = (() => {\n' + strip('../client/shared/shake-field.js') + '\nreturn { createShakeField };\n})();\n'
    + strip('../client/shared/experience.js');
  const experience = vm.runInContext(source + '\ncreateExperience()', context);
  return { experience, scene, tick: () => loop() };
}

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

test('a shake raises the ground, tilting moves only a mountain that is already there, and it sinks after the hand stops', () => {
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
  const lean = (strength, roll) => { for (let i = 0; i < 6; i++) { e.receive('shake', { sourceId: 'a', strength, x: strength, y: 0, z: 0, roll, pitch: 0, twist: 0 }); tick(); } return top(); };
  const middle = lean(0.8, 0), right = lean(0.8, 1), left = lean(0, -1);   // 手を止めても、傾きで動かせる
  assert.ok(middle.height > 0 && left.height > 0);
  assert.ok(left.x < middle.x && middle.x < right.x);
  e.receive('shake', { sourceId: 'b', strength: 0.8, x: 0, y: -0.8, z: 0 });
  tick();
  assert.equal(e.stats().shakes, 2);
  e.receive('source-left', { sourceId: 'b' });
  for (let i = 0; i < 160; i++) tick();
  assert.equal(top().height, 0);
  assert.equal(e.stats().shakes, 0);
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
