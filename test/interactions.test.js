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
    document: { body: { appendChild() {} } },
    devicePixelRatio: 1, innerWidth: 500, innerHeight: 1000,
    addEventListener() {}, performance, Math, Float32Array
  });
  const source = fs.readFileSync(new URL('../client/shared/experience.js', import.meta.url), 'utf8')
    .replace("import * as THREE from 'three';", '').replace('export function', 'function');
  const experience = vm.runInContext(source + '\ncreateExperience()', context);
  return { experience, scene, tick: () => loop() };
}

test('simultaneous participants keep separate strokes and clear only their own flowers', () => {
  const { experience: e, scene } = sceneHarness();
  e.receive('draw', { sourceId: 'a', type: 'start', x: 0.1, y: 0.1 });
  e.receive('draw', { sourceId: 'b', type: 'start', x: 0.9, y: 0.9 });
  e.receive('draw', { sourceId: 'a', type: 'end', x: 0.2, y: 0.2 });
  e.receive('draw', { sourceId: 'b', type: 'move', x: 0.8, y: 0.8 });
  const lines = scene.children.filter(object => object.isLine);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].geometry.drawRange.count, 2);
  assert.equal(lines[1].geometry.drawRange.count, 2);
  assert.ok(lines[0].geometry.attributes.position.getX(1) < 0);
  assert.ok(lines[1].geometry.attributes.position.getX(1) > 0);
  e.receive('draw-clear', { sourceId: 'a' });
  assert.deepEqual(scene.children.filter(object => object.isLine), [lines[1]]);
  assert.ok(scene.children.filter(object => object.isGroup).every(f => f.userData.sourceId === 'b'));
  e.receive('draw', { sourceId: 'b', type: 'end', x: 0.7, y: 0.7 });
  assert.equal(lines[1].geometry.drawRange.count, 3);
});

test('voice combines participants without a silent participant cancelling another; shake renders', () => {
  const { experience: e, scene, tick } = sceneHarness();
  e.receive('voice', { sourceId: 'a', volume: 0.6 });
  e.receive('voice', { sourceId: 'b', volume: 0 });
  e.receive('shake', { sourceId: 'b', strength: 0.5 });
  tick();
  assert.ok(scene.children[0].scale.x > 3);
  assert.equal(scene.children.filter(o => o.geometry?.type === 'RingGeometry').length, 1);
  e.receive('source-left', { sourceId: 'a' });
  tick();
  assert.equal(scene.children[0].scale.x, 0.8);
});

test('relay identifies senders, preserves rapid start/end, rejects invalid input and targets displays only', () => {
  let connect;
  const sent = [];
  const io = { on(event, handler) { connect = handler; }, to(room) { return { emit(event, data) { sent.push({ room, event, data }); } }; } };
  attachRelay(io);
  function client(id) {
    const handlers = new Map();
    connect({ id, on(event, handler) { handlers.set(event, handler); }, join() {} });
    return (event, data) => handlers.get(event)(data);
  }
  const a = client('a'), b = client('b');
  a('draw', { type: 'start', x: 0, y: 0, sourceId: 'forged' });
  b('draw', { type: 'start', x: 1, y: 1 });
  a('draw', { type: 'end', x: 0, y: 0 });
  assert.equal(sent.length, 3);
  assert.equal(sent[0].data.sourceId, 'a');
  assert.equal(sent[1].data.sourceId, 'b');
  assert.equal(sent[2].data.type, 'end');
  a('voice', { volume: 10 });
  assert.equal(sent.length, 3);
  a('draw-clear');
  assert.equal(sent.at(-1).data.sourceId, 'a');
  b('disconnect');
  assert.equal(sent.at(-1).event, 'source-left');
  assert.ok(sent.every(message => message.room === 'displays'));
});

test('input renders locally, sends connected events once, and never subscribes to others', () => {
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
    createExperience: () => ({ canvas: element('canvas'), receive: (...args) => local.push(args), startAudio: () => Promise.resolve() }),
    io: () => socket, document: { getElementById: element },
    window: { isSecureContext: false, addEventListener() {} }, performance
  });
  const source = fs.readFileSync(new URL('../client/shared/input.js', import.meta.url), 'utf8')
    .replace("import { createExperience } from './experience.js';", '');
  vm.runInContext(source, context);
  element('start').handlers.click();
  const canvas = element('canvas');
  canvas.handlers.pointerdown({ pointerId: 1, clientX: 20, clientY: 30 });
  canvas.handlers.pointerup({ type: 'pointerup', pointerId: 1, clientX: 25, clientY: 35 });
  assert.equal(local.length, 2);
  assert.equal(remote.length, 2);
  assert.equal(local[0][1].sourceId, 'local');
  assert.equal(remote[0][1].sourceId, undefined);
  assert.deepEqual(subscriptions, ['connect', 'disconnect']);
  socket.connected = false;
  canvas.handlers.pointerdown({ pointerId: 2, clientX: 40, clientY: 50 });
  assert.equal(local.length, 3);
  assert.equal(remote.length, 2);
});
