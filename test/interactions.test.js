import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { attachRelay } from '../server/relay.js';

function sceneHarness() {
  let scene, loop;
  class Scene extends THREE.Scene { constructor() { super(); scene = this; } }
  class Renderer {
    domElement = {};
    setPixelRatio() {}
    setSize() {}
    setAnimationLoop(callback) { loop = callback; }
    render() {}
  }
  class Clock { elapsedTime = 0; getDelta() { this.elapsedTime += 0.1; return 0.1; } }
  const context = vm.createContext({
    THREE: { ...THREE, Scene, WebGLRenderer: Renderer, Clock },
    document: {
      body: { appendChild() {} },
      createElement: () => ({ getContext: () => ({ beginPath() {}, arc() {}, fill() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) }) })
    },
    devicePixelRatio: 1, innerWidth: 500, innerHeight: 1000,
    addEventListener() {}, performance, Math, Float32Array, Uint16Array
  });
  const source = fs.readFileSync(new URL('../client/shared/experience.js', import.meta.url), 'utf8')
    .replace("import * as THREE from 'three';", '').replace('export function', 'function');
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
  assert.ok(a.material.color.r > a.material.color.b && b.material.color.b > b.material.color.r);   // each tip glows in its owner's hue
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

test('voice combines participants without a silent participant cancelling another; shake renders', () => {
  const { experience: e, scene, tick } = sceneHarness();
  e.receive('voice', { sourceId: 'a', volume: 0.6 });
  e.receive('voice', { sourceId: 'b', volume: 0 });
  e.receive('shake', { sourceId: 'b', strength: 0.5 });
  tick();
  const blob = named(scene, 'voice')[0];
  assert.ok(blob.scale.x > 3);
  assert.ok(named(scene, 'glitch').length >= 2);
  e.receive('source-left', { sourceId: 'a' });
  tick();
  assert.equal(blob.scale.x, 0.8);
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
  assert.equal(sent.length, 3);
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
    io: () => socket, document: { getElementById: element },
    window: { isSecureContext: false, addEventListener() {} }, performance
  });
  const source = fs.readFileSync(new URL('../client/shared/input.js', import.meta.url), 'utf8')
    .replace("import { createPad } from './pad.js';", '');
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
