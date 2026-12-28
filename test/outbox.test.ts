import assert from 'node:assert/strict';
import test from 'node:test';
import { createOutbox } from '../client/input/outbox.ts';
import { INPUT_MS, type Input } from '../shared/protocol.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the phone sends the first touch at once, then gathers what happens into one message', async () => {
  const sent: Input[] = [];
  const outbox = createOutbox((input) => !!sent.push(input));
  outbox.add({ draw: [{ type: 'start', x: 0, y: 0 }] });
  assert.equal(sent.length, 1);
  for (const x of [0.1, 0.2]) outbox.add({ draw: [{ type: 'move', x, y: 0 }] });
  for (const volume of [0.2, 0.4]) outbox.add({ voice: { volume } });
  assert.equal(sent.length, 1);
  await wait(INPUT_MS + 20);
  assert.deepEqual(sent[1], { draw: [{ type: 'move', x: 0.1, y: 0 }, { type: 'move', x: 0.2, y: 0 }], voice: { volume: 0.4 } });
  await wait(INPUT_MS + 20);
  assert.equal(sent.length, 2); // 何も起きなければ、送らない
});

test('the start of a voice does not wait for the next message', () => {
  const sent: Input[] = [];
  const outbox = createOutbox((input) => !!sent.push(input));
  outbox.add({ draw: [{ type: 'start', x: 0, y: 0 }] });
  outbox.add({ voice: { volume: 0.5 } }, true);
  assert.deepEqual(sent[1], { voice: { volume: 0.5 } });
});
