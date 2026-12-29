import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// 画面なしの Chrome を立ち上げて、ページを動かすための道具(DevTools プロトコル)

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

let opened = 0;

export async function openChrome({ width = 1600, height = 900, flags = [] as string[] } = {}) {
  const port = 20000 + ((process.pid + opened++ * 7919) % 20000),
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inex-chrome-'));
  const chrome = spawn(
    CHROME,
    ['--headless=new', '--use-angle=metal', '--enable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${width},${height}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', ...flags, 'about:blank'],
    { stdio: 'ignore' },
  );
  process.on('exit', () => chrome.kill());

  let address: string | undefined;
  for (let i = 0; i < 50 && !address; i++) {
    await sleep(200);
    const pages: { type: string; webSocketDebuggerUrl: string }[] = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json(), () => []);
    address = pages.find((page) => page.type === 'page')?.webSocketDebuggerUrl;
  }
  if (!address) throw new Error('Chrome が立ち上がりません');
  const socket = new WebSocket(address);
  await new Promise((done) => (socket.onopen = done));

  const waiting = new Map<number, (result: any) => void>(),
    errors = new Set<string>(), // ページで出たエラーと警告
    listeners = new Map<string, (params: any) => void>(); // 知らせの名前 → 受け取る関数
  let last = 0;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      waiting.get(m.id)?.(m.result ?? m.error);
      waiting.delete(m.id);
    } else if (listeners.has(m.method)) listeners.get(m.method)!(m.params);
    else if (m.method === 'Runtime.exceptionThrown') errors.add(m.params.exceptionDetails.exception?.description?.slice(0, 500) ?? m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.add(m.params.args.map((a: any) => a.value ?? a.description).join(' ').slice(0, 1500));
  };
  const send = (method: string, params = {}) =>
    new Promise<any>((done) => {
      waiting.set(++last, done);
      socket.send(JSON.stringify({ id: last, method, params }));
    });
  await Promise.all(['Runtime', 'Page', 'Network', 'Profiler'].map((name) => send(`${name}.enable`)));
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  return {
    send,
    errors,
    on: (method: string, listener: (params: any) => void) => void listeners.set(method, listener),
    async open(url: string) {
      await send('Page.navigate', { url });
      await sleep(2000);
    },
    // ページの中で fn(...args) を動かして、結果をもらう
    async run<A extends unknown[], R>(fn: (...args: A) => R, ...args: A): Promise<Awaited<R>> {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(${fn})(...${JSON.stringify(args)})` });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    async close() {
      socket.close();
      const gone = new Promise((done) => chrome.once('exit', done));
      chrome.kill();
      await gone;
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
