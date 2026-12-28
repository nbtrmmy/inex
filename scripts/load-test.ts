// inEX 負荷テスト: 擬似スマホ N 台が同時に描く・声を出す・振るとき、スクリーンへの届き方と遅れを測る。
//
// 使い方(ターミナルを2つ使う):
//   1) TUNNEL=none STATS=1 npm start            … サーバー(トンネルなし)。Chrome で /display を開いておくと実際の描画負荷も見られる
//   2) npm run load-test                          … 50台・30秒
//      npm run load-test -- --clients 120 --seconds 20
//
// 擬似スマホは「外部からの参加者」として扱われ(転送ヘッダーを付ける)、同時接続の上限(MAX_CLIENTS)の対象になる。
// 送り方は本物のスマホと同じ部品(outbox.ts)を使う。同じ Mac の中で測るので、ネットワーク(Tailscale Funnel)の遅れは含まない。
import { io, type Socket } from 'socket.io-client';
import { createOutbox } from '../client/input/outbox.ts';
import type { Draw, PhoneToServer, ServerToClient } from '../shared/protocol.ts';
import { readArgs } from './args.ts';

type Client = Socket<ServerToClient, PhoneToServer>;

const args = readArgs({ url: 'http://127.0.0.1:3000', clients: '50', seconds: '30' });
const { url } = args,
  clients = Number(args.clients),
  seconds = Number(args.seconds);

const touchedAt = new Map<string, number>(); // 遅れの測定用: `${id}|${x}|${y}` → 指が動いた時刻
const latencies: number[] = [];
const drawn = { sent: 0, received: 0 };
let connected = 0,
  refused = 0,
  failed = 0,
  messages = 0, // スマホ → サーバー
  bytes = 0,
  frames = 0; // サーバー → スクリーン
const timers: ReturnType<typeof setInterval>[] = [];
const sockets: Client[] = [];

const percentile = (list: number[], p: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? NaN;

// ---------- スクリーン役(この Mac からの接続) ----------
const display: Client = io(url, { transports: ['websocket'] });
try {
  await new Promise<void>((resolve, reject) => {
    display.on('connect', resolve);
    display.on('connect_error', reject);
  });
} catch (error) {
  console.error(`サーバーにつながりません(${url}): ${(error as Error).message}\n先に TUNNEL=none STATS=1 npm start を起動してください。`);
  process.exit(1);
}
display.emit('join-display');
display.on('frame', ({ people }) => {
  frames++;
  for (const { id, draw } of people) {
    for (const d of draw ?? []) {
      drawn.received++;
      if (d.type === 'clear') continue;
      const key = `${id}|${d.x}|${d.y}`,
        t = touchedAt.get(key);
      if (t === undefined) continue;
      latencies.push(performance.now() - t);
      touchedAt.delete(key);
    }
  }
});

// ---------- 擬似スマホ ----------
function phone(index: number) {
  const id = `load-test-${process.pid}-${index}`;
  const socket: Client = io(url, {
    transports: ['websocket'],
    reconnection: false,
    auth: { id },
    extraHeaders: { 'x-forwarded-for': `203.0.113.${index % 250}` }, // 外部の参加者として数えてもらう
  });
  sockets.push(socket);
  // 参加が認められると色(assigned)が届く。満員のときは届かずに full が来る
  socket.on('assigned', () => {
    connected++;
    behave(socket, id);
  });
  socket.on('full', () => void refused++);
  socket.on('connect_error', () => void failed++);
}

function behave(socket: Client, id: string) {
  const outbox = createOutbox((input) => {
    messages++;
    bytes += JSON.stringify(input).length;
    socket.emit('input', input);
    return true;
  });
  const every = (ms: number, fn: () => void) => timers.push(setInterval(fn, ms));
  const draw = (type: 'start' | 'move' | 'end', x: number, y: number) => {
    const d: Draw = { type, x, y };
    drawn.sent++;
    outbox.add({ draw: [d] });
  };
  // 描く: 1〜3秒のストロークを 60Hz で動かし、0.3〜1.5秒休む
  let drawing = false,
    angle = Math.random() * 6.28,
    until = 0,
    n = 0;
  const cx = Math.random(),
    cy = Math.random();
  every(16, () => {
    const now = performance.now();
    if (now >= until) {
      drawing = !drawing;
      until = now + (drawing ? 1000 + Math.random() * 2000 : 300 + Math.random() * 1200);
      draw(drawing ? 'start' : 'end', cx, cy);
    } else if (drawing) {
      angle += 0.08;
      const at = (center: number, off: number) => Math.min(1, Math.max(0, center + off * 0.2 + Math.random() * 1e-6)),
        x = at(cx, Math.cos(angle)),
        y = at(cy, Math.sin(angle));
      if (n++ % 4 === 0) touchedAt.set(`${id}|${x}|${y}`, now); // 4回に1回だけ遅れを測る
      draw('move', x, y);
    }
  });
  // 声: 約 20Hz(本物のスマホと同じ間隔・同じ項目)
  every(50, () => outbox.add({ voice: { volume: Math.random() * 0.6, pitch: 0.4, clarity: 0.9, brightness: 0.3, wave: Array.from({ length: 32 }, () => Math.round(Math.random() * 100) / 100) } }));
  // 振る: ときどき 1 秒ほど
  let shakeUntil = 0;
  every(33, () => {
    const now = performance.now();
    if (now > shakeUntil + 3000 && Math.random() < 0.02) shakeUntil = now + 1000;
    const x = Math.sin(now / 60);
    if (now < shakeUntil) outbox.add({ shake: { strength: Math.abs(x), x, y: 0, z: 0 } });
  });
}

console.log(`擬似スマホ ${clients} 台で ${seconds} 秒間の負荷テストを開始(${url})`);
for (let i = 0; i < clients; i++) setTimeout(() => phone(i), i * 20); // 一斉ではなく少しずつつなぐ

// ---------- 途中経過 ----------
const delays = (list: number[]) => `中央値 ${percentile(list, 0.5).toFixed(1)}ms · 95% ${percentile(list, 0.95).toFixed(1)}ms · 99% ${percentile(list, 0.99).toFixed(1)}ms`;
let before = { messages, bytes, frames, latencies: 0 };
const progress = setInterval(() => {
  console.log(
    `  参加 ${connected} · 満員で拒否 ${refused} · スマホから ${((messages - before.messages) / 5).toFixed(0)} 通/秒(${(((bytes - before.bytes) * 8) / 5e6).toFixed(1)} Mbit/秒)` +
      ` · スクリーンへ ${((frames - before.frames) / 5).toFixed(0)} 通/秒 · 遅れ ${delays(latencies.slice(before.latencies))}`,
  );
  before = { messages, bytes, frames, latencies: latencies.length };
}, 5000);

// ---------- 終了と結果 ----------
setTimeout(() => {
  clearInterval(progress);
  timers.forEach(clearInterval);
  setTimeout(() => {
    // 送信中のものが届くのを少し待つ
    console.log('\n===== 結果 =====');
    console.log(`参加できた: ${connected} / ${clients} 台(満員で拒否 ${refused}、接続失敗 ${failed})`);
    console.log(`スクリーンに届いた点: ${drawn.received} / ${drawn.sent}(${((drawn.received / drawn.sent) * 100).toFixed(1)}%)`);
    console.log(`指が動いてから届くまで(${latencies.length} 件): ${delays(latencies)} · 最大 ${percentile(latencies, 1).toFixed(1)}ms`);
    process.exit(0);
  }, 1000);
}, seconds * 1000 + clients * 20);
