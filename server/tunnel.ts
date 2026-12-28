import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

// ---------- トンネル ----------
// どちらも失敗しても、Mac の共有画面は動かし続ける。
let tunnel: ChildProcess | null = null;
let port = 3000;
let onUrl: (url: string) => void = () => {};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { tunnel?.kill(); process.exit(0); });

function tailscaleRunning() {
  const result = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  try {
    const status = JSON.parse(result.stdout);
    return status.BackendState === 'Running' ? status.Self?.DNSName?.replace(/\.$/, '') : null;
  } catch { return null; }
}

export function startTunnel(options: { port: number; onUrl: (url: string) => void }) {
  ({ port, onUrl } = options);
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
function startFunnel(dnsName: string) {
  console.log('Tailscale Funnel で公開中…');
  const child = tunnel = spawn('tailscale', ['funnel', `127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let announced = false;
  const scan = (chunk: unknown) => {
    const text = String(chunk);
    // Funnel が未許可のときは、許可用のリンクが出るのでそのまま見せる
    if (/not enabled|enable|login\.tailscale\.com|error|denied/i.test(text)) console.log(text.trim().replace(/^/gm, '  [tailscale] '));
    if (!announced && text.includes(dnsName)) { announced = true; onUrl(`https://${dnsName}/input`); }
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
  const errors: string[] = [];
  const scan = (chunk: unknown) => {
    const text = String(chunk);
    for (const line of text.split('\n')) if (/ERR|error|failed|429/i.test(line)) errors.push(line.trim());
    const match = found ? null : text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (match) { found = true; attempt = 0; onUrl(`${match[0]}/input`); }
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
