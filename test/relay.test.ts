import assert from 'node:assert/strict';
import test from 'node:test';
import { attachRelay, type Client, type Io } from '../server/relay.ts';
import type { Frame } from '../shared/protocol.ts';

// Socket.IO の代わり。スマホ役が送ったものと、スクリーンに届いたものを記録する
function createRelay(options: { maxClients?: number } = {}) {
  const frames: Frame[] = [];
  let connect: (socket: Client) => void = () => {};
  const io = { on: (_: string, handler: typeof connect) => (connect = handler), to: (room: string) => ({ emit: (_: string, frame: Frame) => (assert.equal(room, 'displays'), frames.push(frame)) }) };
  const relay = attachRelay(io as unknown as Io, { isHost: (socket) => (socket as unknown as { local: boolean }).local, ...options });
  function client(id: string, { local = false, hue }: { local?: boolean; hue?: unknown } = {}) {
    const handlers = new Map<string, (data?: unknown) => void>(),
      got: { event: string; data: any }[] = [],
      rooms: string[] = [];
    const me = {
      got,
      rooms,
      connected: true,
      send: (event: string, data?: unknown) => handlers.get(event)?.(data),
      input: (data: unknown) => handlers.get('input')?.(data),
      hue: () => got.find((m) => m.event === 'assigned')?.data.hue as number,
    };
    connect({
      id: `socket-${id}`, local, handshake: { auth: { id, hue }, headers: {} },
      on: (event: string, handler: (data?: unknown) => void) => handlers.set(event, handler),
      emit: (event: string, data: unknown) => got.push({ event, data }),
      join: (room: string) => rooms.push(room),
      disconnect: () => { me.connected = false; handlers.get('disconnect')?.(); },
    } as unknown as Client);
    return me;
  }
  const people = () => frames.flatMap((frame) => frame.people);
  return { ...relay, frames, people, client };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the first input goes out at once, and what follows is gathered into one frame', async () => {
  const { client, frames } = createRelay();
  const a = client('phone-aaaa'), b = client('phone-bbbb');
  a.input({ draw: [{ type: 'start', x: 0, y: 0 }], sourceId: 'forged' });
  assert.equal(frames.length, 1); // 待たされない
  a.input({ draw: [{ type: 'move', x: 0.1, y: 0 }], voice: { volume: 0.3 } });
  a.input({ draw: [{ type: 'end', x: 0.2, y: 0 }], voice: { volume: 0.6 } });
  b.input({ draw: [{ type: 'start', x: 1, y: 1 }] });
  await wait(40);
  assert.equal(frames.length, 2);
  const [first, second] = frames[1].people;
  assert.deepEqual(first.draw, [{ type: 'move', x: 0.1, y: 0 }, { type: 'end', x: 0.2, y: 0 }]); // 描いた点は、順番どおり全部
  assert.deepEqual(first.voice, { volume: 0.6 }); // 声は、いちばん新しい値
  assert.deepEqual([first.id, first.hue, second.id, second.hue], ['phone-aaaa', a.hue(), 'phone-bbbb', b.hue()]);
  assert.notEqual(a.hue(), b.hue());
});

test('the end of a voice is never lost, even right after a loud one', async () => {
  const { client, people } = createRelay();
  const a = client('phone-aaaa');
  for (const volume of [0.1, 0.9, 0]) a.input({ voice: { volume } });
  await wait(40);
  assert.deepEqual(people().map((p) => p.voice?.volume), [0.1, 0]);
});

test('bad values are refused, and only known fields are passed on', async () => {
  const { client, frames, people } = createRelay();
  const a = client('phone-aaaa');
  const still = { strength: 0, x: 0, y: 0, z: 0 };
  for (const bad of [
    null, 'x', {}, { draw: 'x' }, { draw: [{ type: 'move', x: 2, y: 0 }, { type: 'jump', x: 0, y: 0 }, { type: 'move', x: 0, y: 0, ratio: 99 }, null] },
    { voice: { volume: 10 } }, { shake: { ...still, away: 2 } }, { voice: { volume: 0.5, wave: [1, 2] } }, { voice: { volume: 0.5, bands: [1, 0] } }, { voice: { volume: 0.5, bands: Array(7).fill(-0.1) } }, { voice: { volume: 0.5, sound: [0, 0, 0] } }, { voice: { volume: NaN } }, { voice: { volume: 0.5, side: 2 } }, { voice: { volume: 0.5, pitch: '1' } },
    { shake: { strength: 0.5 } }, { shake: { ...still, x: 2 } }, { shake: { ...still, x: '1' } }, { shake: { ...still, rollSpeed: 1.5 } }, { shake: { ...still, roll: -2 } }, { shake: { ...still, facing: [0, 0, 1] } }, { shake: { ...still, facing: [0, 0, 0, 2] } },
  ]) a.input(bad);
  await wait(40);
  assert.equal(frames.length, 0);
  a.input({ junk: 1, draw: [{ type: 'start', x: 0.5, y: 0.5, ratio: 0.5, junk: '<script>', hue: 99 }], voice: { volume: 0.5, pitch: 0.4, side: -1, wave: Array(32).fill(0.5), bands: Array(7).fill(0.2), sound: [0.1, 0.2, 0.3, 0.5], extra: 'x' }, shake: { ...still, roll: 0.3, away: -0.6, twistSpeed: -0.2, facing: [0, 0.6, 0, 0.8], extra: 1 } });
  const { id, hue, ...rest } = people()[0];
  assert.deepEqual(rest, { draw: [{ type: 'start', x: 0.5, y: 0.5, ratio: 0.5 }], voice: { volume: 0.5, pitch: 0.4, side: -1, wave: Array(32).fill(0.5), bands: Array(7).fill(0.2), sound: [0.1, 0.2, 0.3, 0.5] }, shake: { ...still, roll: 0.3, away: -0.6, twistSpeed: -0.2, facing: [0, 0.6, 0, 0.8] } });
});

test('someone who reconnects keeps their id and color, and is not reported as gone', async () => {
  const { client, frames, participants } = createRelay();
  const before = client('phone-aaaa');
  client('phone-bbbb');
  const after = client('phone-aaaa'); // 電波が変わった。古い接続は、まだ切れたと分かっていない
  assert.equal(before.connected, false);
  assert.equal(after.hue(), before.hue());
  assert.equal(participants.size, 2);
  before.input({ voice: { volume: 0.5 } }); // 古い接続からは、もう受け取らない
  await wait(40);
  assert.equal(frames.length, 0);
  after.send('disconnect');
  await wait(40);
  assert.deepEqual(frames.flatMap((frame) => frame.left), ['phone-aaaa']);
  assert.equal(client('phone-aaaa').hue(), before.hue());
  // サーバーが再起動したあとは、スマホが覚えている色を使う
  const restarted = createRelay();
  assert.equal(restarted.client('phone-aaaa', { hue: 0.123 }).hue(), 0.123);
  assert.ok(restarted.client('phone-cccc', { hue: 'red' }).hue() >= 0);
});

test('the number of phones is limited, the host is not counted, and only the host can be a display', () => {
  const { client, stats, phones } = createRelay({ maxClients: 2 });
  const host = client('host-aaaa', { local: true }), a = client('phone-aaaa');
  client('phone-bbbb');
  const c = client('phone-cccc');
  assert.deepEqual([c.got.map((m) => m.event), c.connected, stats.refused], [['full'], false, 1]);
  assert.equal(phones(), 2);
  a.send('disconnect');
  assert.equal(client('phone-dddd').connected, true); // 空いた席に入れる
  host.send('join-display');
  a.send('join-display');
  assert.deepEqual([host.rooms, a.rooms], [['displays'], []]);
});
