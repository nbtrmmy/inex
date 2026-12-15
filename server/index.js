import express from 'express';
import { spawn, spawnSync } from 'node:child_process';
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
import { attachRelay } from './relay.js';

// 起動方法:
//   npm run dev  … 公開モード(既定)。トンネルで正規の HTTPS URL を作り、共有画面に QR を表示する。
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
const isLocal = headers => mode === 'lan' || (
  loopbackHost.test(headers.host ?? '') &&
  !headers['cf-connecting-ip'] && !headers['x-forwarded-for'] && !headers['tailscale-funnel-request']
);

// 開発中は毎回最新のスクリプトを読ませる(Safari が古い JS を使い続けるのを防ぐ)
app.use('/shared', express.static(path.join(root, 'client/shared'), { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
app.use('/vendor/three', express.static(path.join(root, 'node_modules/three/build')));
app.use('/vendor/three-addons', express.static(path.join(root, 'node_modules/three/examples/jsm')));
app.use('/vendor/tone', express.static(path.join(root, 'node_modules/tone/build')));
app.get('/', (_req, res) => res.redirect('/input'));
app.get('/input', (_req, res) => res.sendFile(path.join(root, 'client/input/index.html')));
app.get('/display', (req, res) => {
  if (!isLocal(req.headers)) return res.status(403).send('The display runs on the host computer only.');
  res.sendFile(path.join(root, 'client/display/index.html'));
});

let server;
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

const io = new Server(server, { maxHttpBufferSize: 10_000, cors: { origin: false } });

// 共有画面に出す「参加用 URL と QR」。トンネルの URL は起動のたびに変わるので、決まったら画面へ配る。
let joinInfo = null;
async function setJoinUrl(url) {
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, color: { dark: '#151515', light: '#b8ff1f' } });
  console.log(`\n  スマホの参加URL: ${url}`);
  // 参加は事前に印刷した QR で行う。スクリーンに QR を出すのは SHOW_QR=1 のときだけ(URL が変わる予備トンネル用)
  if (process.env.SHOW_QR !== '1') return console.log('  (スクリーンには QR を出しません。緊急時は SHOW_QR=1 npm run dev)\n');
  joinInfo = { url, qr };
  io.to('displays').emit('join-info', joinInfo);
  console.log('  (共有画面に QR コードも表示されます)\n');
}

const maxClients = Number(process.env.MAX_CLIENTS || 150);
const relay = attachRelay(io, {
  canDisplay: socket => isLocal(socket.handshake.headers),
  onDisplayJoin: socket => joinInfo && socket.emit('join-info', joinInfo),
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
    console.log(`[stats] 参加 ${relay.participants.size}/${maxClients} · 接続 ${io.engine.clientsCount} · 転送 ${perSec.toFixed(0)}/秒` +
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
      console.warn(`\n⚠ 別のサーバーがポート ${port} を使っています(古い npm run dev / lan の可能性)。` +
        `\n  その端末で Ctrl+C するか、lsof -nP -iTCP:${port} -sTCP:LISTEN で確認して止めてください。\n`);
    });
    probe.on('error', () => {});
  }
  if (mode === 'lan') {
    const lanIp = Object.values(os.networkInterfaces()).flat().find(a => a?.family === 'IPv4' && !a.internal)?.address;
    if (lanIp) setJoinUrl(`https://${lanIp}:${port}/input`);
    else console.log('LAN の IPv4 が見つかりません。IPv6 のみの場合は HOST=:: で起動してください。');
  } else {
    startTunnel();
  }
});

// ---------- トンネル ----------
// どちらも失敗しても、Mac の共有画面は動かし続ける。
let tunnel = null;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { tunnel?.kill(); process.exit(0); });

function tailscaleRunning() {
  const result = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  try {
    const status = JSON.parse(result.stdout);
    return status.BackendState === 'Running' ? status.Self?.DNSName?.replace(/\.$/, '') : null;
  } catch { return null; }
}

function startTunnel() {
  const choice = process.env.TUNNEL;
  if (choice === 'none') return console.log('トンネルなしで起動しました(この Mac からだけ使えます)。');
  const dnsName = choice === 'cloudflare' ? null : tailscaleRunning();
  if (dnsName) return startFunnel(dnsName);
  if (choice === 'tailscale') {
    console.error('Tailscale が起動していません。メニューバーの Tailscale を起動・ログインしてから、もう一度 npm run dev してください。');
    return;
  }
  console.log('Tailscale が動いていないので、Cloudflare の一時 URL を使います(起動のたびに URL が変わります)。');
  startCloudflare();
}

// Tailscale Funnel: https://<Mac名>.<tailnet>.ts.net で固定。
// 前面で動かすので、サーバーを止めると公開も止まる(ポートが開きっぱなしにならない)。
function startFunnel(dnsName) {
  console.log('Tailscale Funnel で公開中…');
  const child = tunnel = spawn('tailscale', ['funnel', `127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let announced = false;
  const scan = chunk => {
    const text = String(chunk);
    // Funnel が未許可のときは、許可用のリンクが出るのでそのまま見せる
    if (/not enabled|enable|login\.tailscale\.com|error|denied/i.test(text)) console.log(text.trim().replace(/^/gm, '  [tailscale] '));
    if (!announced && text.includes(dnsName)) { announced = true; setJoinUrl(`https://${dnsName}/input`); }
  };
  child.stdout.on('data', scan);
  child.stderr.on('data', scan);
  child.on('exit', code => {
    if (code == null) return; // 自分で止めたとき
    console.error(`Tailscale Funnel が終了しました(code ${code})。上のメッセージを確認してください。共有画面はそのまま使えます。`);
  });
}

// Cloudflare 一時トンネル(予備)。失敗したら間隔をあけて自動で再試行する。
let attempt = 0;
function startCloudflare() {
  attempt++;
  console.log(attempt === 1 ? '公開用のトンネルを準備中…(数秒かかります)' : `トンネルを再試行中…(${attempt}回目)`);
  const child = tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', () => console.error('cloudflared が見つかりません。`brew install cloudflared` でインストールしてください(共有画面は使えます)。'));
  let found = false;
  const errors = [];
  const scan = chunk => {
    const text = String(chunk);
    for (const line of text.split('\n')) if (/ERR|error|failed|429/i.test(line)) errors.push(line.trim());
    const match = !found && text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (match) { found = true; attempt = 0; setJoinUrl(`${match[0]}/input`); }
  };
  child.stdout.on('data', scan);
  child.stderr.on('data', scan);
  child.on('exit', code => {
    if (code == null) return;
    console.error(`トンネルが終了しました(code ${code})。共有画面はそのまま使えます。`);
    if (errors.length) console.error('  cloudflared のエラー:\n    ' + errors.slice(-3).join('\n    '));
    if (errors.some(line => /429|Too Many Requests/i.test(line))) console.error('  → 短時間に何度も起動したため制限されています。少し待つと直ります。');
    const wait = Math.min(60, 5 * 2 ** Math.min(attempt - 1, 4));
    console.error(`  ${wait}秒後に自動で再試行します。`);
    setTimeout(startCloudflare, wait * 1000);
  });
}
