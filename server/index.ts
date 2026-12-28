import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import https from 'node:https';
import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { Server } from 'socket.io';
import { buildClient } from './client.ts';
import { attachRelay, type Io } from './relay.ts';
import { startTunnel } from './tunnel.ts';

// 起動方法:
//   npm start    … 本番。npm run dev はこれに加えて、client/ を保存するたびに画面を作り直す。
//   どちらも公開モード(既定)。トンネルで正規の HTTPS URL を作り、共有画面に QR を表示する。
//                  スマホは Wi-Fi でもモバイル回線でもよく、証明書の警告も出ない。
//                  Tailscale が動いていれば Tailscale Funnel(固定 URL)、なければ Cloudflare(毎回変わる URL)。
//                  TUNNEL=tailscale / TUNNEL=cloudflare で明示もできる。TUNNEL=none はトンネルなし(手元の試験用)。
//   MAX_CLIENTS=150 … 同時に参加できるスマホの上限(既定 150)。STATS=1 … 5秒ごとに負荷の状況を表示。
//   npm run lan  … 同じ Wi-Fi 内だけで動かす旧方式。mkcert の証明書が必要。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.env.MODE === 'lan' ? 'lan' : 'tunnel';
const port = Number(process.env.PORT || 3000);

const app = express();
app.disable('x-powered-by');

// 公開モードのサーバーは 127.0.0.1 だけで待ち受ける。トンネル経由のアクセスも 127.0.0.1 から来るので、
// 「宛先が localhost で、転送ヘッダー(Cloudflare / Tailscale が付ける)がない」ものだけを Mac 自身とみなす。
const loopbackHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const isLocal = (headers: http.IncomingHttpHeaders) => mode === 'lan' || (
  loopbackHost.test(headers.host ?? '') &&
  !headers['cf-connecting-ip'] && !headers['x-forwarded-for'] && !headers['tailscale-funnel-request']
);

// 画面は、起動のたびに dist/ へ作り直す。--watch なら、client/ を保存するたびに作り直す(ブラウザは再読み込みする)
const dist = await buildClient({ watch: process.argv.includes('--watch') });
app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' })); // 中身が変わると名前も変わる
const page = (name: string) => (_req: express.Request, res: express.Response) =>
  res.sendFile(path.join(dist, name, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } });
app.get('/', (_req, res) => res.redirect('/input'));
app.get('/input', page('input'));
app.get('/display', (req, res) => {
  if (!isLocal(req.headers)) return res.status(403).send('The display runs on the host computer only.');
  page('display')(req, res);
});

let server: http.Server;
if (mode === 'lan') {
  const certPath = path.join(root, 'certs', 'dev-cert.pem');
  const keyPath = path.join(root, 'certs', 'dev-key.pem');
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    console.error('HTTPS証明書がありません。certs/dev-cert.pem と certs/dev-key.pem を配置するか、npm run dev(公開モード)を使ってください。');
    process.exit(1);
  }
  server = https.createServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, app);
} else {
  // HTTPS はトンネル側(Cloudflare)が担当する。手元は HTTP で、外からは直接つながらない。
  server = http.createServer(app);
}

const io: Io = new Server(server, { maxHttpBufferSize: 10_000, cors: { origin: false }, serveClient: false });

// 共有画面に出す「参加用 URL と QR」。トンネルの URL は起動のたびに変わるので、決まったら画面へ配る。
let joinInfo: { url: string; qr: string } | null = null;
async function setJoinUrl(url: string) {
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, color: { dark: '#151515', light: '#b8ff1f' } });
  console.log(`\n  スマホの参加URL: ${url}`);
  // 参加は事前に印刷した QR で行う。スクリーンに QR を出すのは SHOW_QR=1 のときだけ(URL が変わる予備トンネル用)
  if (process.env.SHOW_QR !== '1') return console.log('  (スクリーンには QR を出しません。緊急時は SHOW_QR=1 npm start)\n');
  joinInfo = { url, qr };
  io.to('displays').emit('join-info', joinInfo);
  console.log('  (共有画面に QR コードも表示されます)\n');
}

const maxClients = Number(process.env.MAX_CLIENTS || 150);
const relay = attachRelay(io, {
  isHost: socket => isLocal(socket.handshake.headers),
  onDisplayJoin: socket => { if (joinInfo) socket.emit('join-info', joinInfo); },
  maxClients,
});

// STATS=1: 参加人数・転送数・イベントループの遅れ・メモリを5秒ごとに表示(当日の様子見にも使える)
if (process.env.STATS === '1') {
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  let lastEvents = 0;
  setInterval(() => {
    const perSec = (relay.stats.events - lastEvents) / 5;
    lastEvents = relay.stats.events;
    console.log(`[stats] 参加 ${relay.phones()}/${maxClients} · 接続 ${io.engine.clientsCount} · 受信 ${perSec.toFixed(0)}/秒` +
      ` · 遅れ p99 ${(lag.percentile(99) / 1e6).toFixed(1)}ms · メモリ ${(process.memoryUsage().rss / 1e6).toFixed(0)}MB · 断った接続 ${relay.stats.refused}`);
    lag.reset();
  }, 5000).unref();
}

const host = mode === 'lan' ? (process.env.HOST || '0.0.0.0') : '127.0.0.1';
const scheme = mode === 'lan' ? 'https' : 'http';
server.listen(port, host, () => {
  console.log(`共有画面(このMacで開く): ${scheme}://localhost:${port}/display`);
  if (mode === 'tunnel') console.log('  ※ https ではなく http です。開けない場合は http://127.0.0.1:' + port + '/display');
  // 古いサーバーが IPv6 側で同じポートを使っていると、Safari の localhost がそちらへ行ってしまう
  if (mode === 'tunnel') {
    const probe = net.connect({ host: '::1', port }, () => {
      probe.destroy();
      console.warn(`\n⚠ 別のサーバーがポート ${port} を使っています(古い npm start / dev / lan の可能性)。` +
        `\n  その端末で Ctrl+C するか、lsof -nP -iTCP:${port} -sTCP:LISTEN で確認して止めてください。\n`);
    });
    probe.on('error', () => {});
  }
  if (mode === 'lan') {
    const lanIp = Object.values(os.networkInterfaces()).flat().find(a => a?.family === 'IPv4' && !a.internal)?.address;
    if (lanIp) setJoinUrl(`https://${lanIp}:${port}/input`);
    else console.log('LAN の IPv4 が見つかりません。IPv6 のみの場合は HOST=:: で起動してください。');
  } else {
    startTunnel({ port, onUrl: setJoinUrl });
  }
});
