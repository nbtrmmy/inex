// inEX 負荷テスト: 擬似スマホ N 台が同時に描く・声を出す・振るとき、スクリーンへの届き方と遅れを測る。
//
// 使い方(ターミナルを2つ使う):
//   1) TUNNEL=none STATS=1 npm run dev          … サーバー(トンネルなし)。Chrome で /display を開いておくと実際の描画負荷も見られる
//   2) npm run load-test                          … 50台・30秒
//      npm run load-test -- --clients 120 --seconds 20
//
// 擬似スマホは「外部からの参加者」として扱われ(転送ヘッダーを付ける)、同時接続の上限(MAX_CLIENTS)の対象になる。
// 同じ Mac の中で測るので、ネットワーク(Tailscale Funnel)の遅れは含まない。サーバーとスクリーン側の処理能力を見る試験。
import { io } from 'socket.io-client';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map(part => part.trim().split(/\s+/)).map(([key, value]) => [key, value ?? true]));
const url = args.url || 'http://127.0.0.1:3000';
const clients = Number(args.clients || 50);
const seconds = Number(args.seconds || 30);

const sentAt = new Map();          // 遅れの測定用: `${sourceId}|${x}|${y}` → 送った時刻
const latencies = [];
const received = { draw: 0, voice: 0, shake: 0 };
const sent = { draw: 0, voice: 0, shake: 0 };
let connected = 0, refused = 0, failed = 0;
const timers = [];
const sockets = [];

const percentile = (list, p) => {
  if (!list.length) return NaN;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};

// ---------- スクリーン役(この Mac からの接続) ----------
const display = io(url, { transports: ['websocket'] });
await new Promise((resolve, reject) => {
  display.on('connect', () => { display.emit('join-display'); resolve(); });
  display.on('connect_error', error => reject(new Error(`サーバーにつながりません(${url}): ${error.message}\n先に TUNNEL=none STATS=1 npm run dev を起動してください。`)));
}).catch(error => { console.error(error.message); process.exit(1); });
for (const event of Object.keys(received)) {
  display.on(event, data => {
    received[event]++;
    if (event !== 'draw') return;
    const key = `${data.sourceId}|${data.x}|${data.y}`;
    const t = sentAt.get(key);
    if (t !== undefined) { latencies.push(performance.now() - t); sentAt.delete(key); }
  });
}

// ---------- 擬似スマホ ----------
function phone(index) {
  const socket = io(url, {
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { 'x-forwarded-for': `203.0.113.${index % 250}` }   // 外部の参加者として数えてもらう
  });
  sockets.push(socket);
  // 参加が認められると色(assigned)が届く。満員のときは届かずに full が来る
  socket.on('assigned', () => { connected++; behave(socket); });
  socket.on('full', () => { refused++; });
  socket.on('connect_error', () => { failed++; });
}

function behave(socket) {
  const every = (ms, fn) => timers.push(setInterval(fn, ms));
  // 描く: 1〜3秒のストロークを 60Hz で送り、0.3〜1.5秒休む
  let drawing = false, angle = Math.random() * 6.28, cx = Math.random(), cy = Math.random(), until = 0, n = 0;
  every(16, () => {
    const now = performance.now();
    if (!drawing && now >= until) {
      drawing = true; until = now + 1000 + Math.random() * 2000;
      socket.emit('draw', { type: 'start', x: cx, y: cy }); sent.draw++;
    } else if (drawing && now >= until) {
      drawing = false; until = now + 300 + Math.random() * 1200;
      socket.emit('draw', { type: 'end', x: cx, y: cy }); sent.draw++;
    } else if (drawing) {
      angle += 0.08;
      const x = Math.min(1, Math.max(0, cx + Math.cos(angle) * 0.2 + Math.random() * 1e-6));
      const y = Math.min(1, Math.max(0, cy + Math.sin(angle) * 0.2 + Math.random() * 1e-6));
      if (n++ % 4 === 0) sentAt.set(`${socket.id}|${x}|${y}`, now);   // 4回に1回だけ遅れを測る
      socket.emit('draw', { type: 'move', x, y }); sent.draw++;
    }
  });
  // 声: 約 20Hz
  every(50, () => { // 本物のスマホと同じ間隔・同じ項目
    socket.emit('voice', { volume: Math.random() * 0.6, pitch: 0.4, clarity: 0.9, brightness: 0.3, wave: Array.from({ length: 32 }, () => Math.round(Math.random() * 100) / 100) });
    sent.voice++;
  });
  // 振る: ときどき 1 秒ほど
  let shakeUntil = 0;
  every(105, () => {
    const now = performance.now();
    if (now > shakeUntil + 3000 && Math.random() < 0.05) shakeUntil = now + 1000;
    if (now < shakeUntil) { socket.emit('shake', { strength: Math.random() }); sent.shake++; }
  });
}

console.log(`擬似スマホ ${clients} 台で ${seconds} 秒間の負荷テストを開始(${url})`);
for (let i = 0; i < clients; i++) setTimeout(() => phone(i), i * 20);   // 一斉ではなく少しずつつなぐ

// ---------- 途中経過 ----------
let window5 = { ...received }, lat5 = 0;
const progress = setInterval(() => {
  const rate = key => ((received[key] - window5[key]) / 5).toFixed(0);
  const recent = latencies.slice(lat5);
  console.log(`  参加 ${connected} · 満員で拒否 ${refused} · 受信/秒 描く ${rate('draw')} 声 ${rate('voice')} 振る ${rate('shake')}` +
    ` · 遅れ p50 ${percentile(recent, 0.5).toFixed(1)}ms p95 ${percentile(recent, 0.95).toFixed(1)}ms`);
  window5 = { ...received }; lat5 = latencies.length;
}, 5000);

// ---------- 終了と結果 ----------
setTimeout(() => {
  clearInterval(progress);
  timers.forEach(clearInterval);
  setTimeout(() => {   // 送信中のものが届くのを少し待つ
    const ratio = key => sent[key] ? `${((received[key] / sent[key]) * 100).toFixed(1)}%` : '-';
    console.log('\n===== 結果 =====');
    console.log(`参加できた: ${connected} / ${clients} 台(満員で拒否 ${refused}、接続失敗 ${failed})`);
    console.log(`スクリーンに届いた割合: 描く ${ratio('draw')} · 声 ${ratio('voice')} · 振る ${ratio('shake')}`);
    console.log(`  (送信 描く ${sent.draw} / 声 ${sent.voice} / 振る ${sent.shake})`);
    console.log(`描く操作の遅れ(${latencies.length} 件): 中央値 ${percentile(latencies, 0.5).toFixed(1)}ms · 95% ${percentile(latencies, 0.95).toFixed(1)}ms · 99% ${percentile(latencies, 0.99).toFixed(1)}ms · 最大 ${Math.max(...latencies).toFixed(1)}ms`);
    sockets.forEach(socket => socket.close());
    display.close();
    process.exit(0);
  }, 1000);
}, seconds * 1000 + clients * 20);
