// スマホからスクリーンまでの通しの確認: node tools/phone.ts
// 自分でサーバーを立て(--port 3190。使用中の 3000 には触らない)、本物のスマホの画面とスクリーンを Chrome で開いて、
// 描く・話す(擬似マイク)・振る・電波が切れて戻る、を順に試す
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readArgs } from '../scripts/args.ts';
import { openChrome } from './chrome.ts';

const { port } = readArgs({ port: '3190' }),
  home = `http://127.0.0.1:${port}`;
let failed = 0;
function check(what: string, ok: boolean, detail: unknown = '') {
  if (!ok) failed++;
  console.log(ok ? '○' : '✖', what, typeof detail === 'string' ? detail : JSON.stringify(detail));
}

let server: ChildProcess;
async function startServer() {
  server = spawn(process.execPath, [path.resolve(import.meta.dirname, '../server/index.ts')], { env: { ...process.env, PORT: port, TUNNEL: 'none' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${home}/input`).then((r) => r.ok, () => false)) return;
    await sleep(200);
  }
  throw new Error('サーバーが立ち上がりません');
}
process.on('exit', () => server?.kill());

// 擬似マイクの音: 2 秒静か、2 秒声、のくり返し
const RATE = 48000,
  wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inex-mic-')), 'mic.wav'),
  sound = Buffer.alloc(44 + RATE * 4 * 2);
sound.write('RIFF', 0);
sound.writeUInt32LE(sound.length - 8, 4);
sound.write('WAVEfmt ', 8);
[16, 1 | (1 << 16), RATE, RATE * 2, 2 | (16 << 16)].forEach((n, i) => sound.writeUInt32LE(n, 16 + i * 4));
sound.write('data', 36);
sound.writeUInt32LE(sound.length - 44, 40);
for (let i = 0; i < RATE * 4; i++) {
  const t = i / RATE;
  let v = (Math.random() - 0.5) * 0.003;
  if (t > 2) for (let h = 1; h < 5; h++) v += (0.12 / h) * Math.sin(2 * Math.PI * 180 * h * t);
  sound.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
}
fs.writeFileSync(wav, sound);

await startServer();
const [screen, phone] = await Promise.all([
  openChrome(),
  openChrome({ width: 390, height: 844, flags: ['--disable-features=AudioServiceSandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`] }),
]);
await phone.send('Emulation.setTouchEmulationEnabled', { enabled: true });

// スクリーンに届いたものを数える
async function openScreen() {
  await screen.open(`${home}/display`);
  await screen.run(() => {
    const { inex } = globalThis,
      got = { draw: [] as string[], voice: [] as number[], shake: 0, hues: [] as (number | undefined)[], left: 0 };
    Object.assign(globalThis, { got });
    const note = (hue?: number) => got.hues.includes(hue) || got.hues.push(hue);
    const { hearDraw, hearVoice, hearShake, leave } = inex;
    inex.hearDraw = (id, hue, d) => (note(hue), got.draw.push(d.type), hearDraw(id, hue, d));
    inex.hearVoice = (id, hue, v) => (note(hue), got.voice.push(v.volume), hearVoice(id, hue, v));
    inex.hearShake = (id, hue, s) => (note(hue), got.shake++, hearShake(id, hue, s));
    inex.leave = (id) => (got.left++, leave(id));
  });
}
type Got = { draw: string[]; voice: number[]; shake: number; hues: number[]; left: number };
const got = (): Promise<Got> => screen.run(() => (globalThis as unknown as { got: Got }).got);
const strokes = () => screen.run(() => globalThis.inex.stats().strokes);
const touch = (type: string, x = 0, y = 0) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function drag() {
  await touch('touchStart', 100, 300);
  for (let i = 0; i < 40; i++) {
    await touch('touchMove', 100 + i * 5, 300 + 60 * Math.sin(i / 6));
    await sleep(16);
  }
}
const me = () => phone.run(() => JSON.parse(sessionStorage.getItem('me') ?? '{}') as { id: string; hue: number });
const status = () => phone.run(() => document.getElementById('status')!.textContent);

await openScreen();
await phone.open(`${home}/input`);
check('つながっていれば、何も書かれない', (await status()) === '', await status());
await phone.send('Runtime.evaluate', { userGesture: true, expression: `document.getElementById('start').click()` });
await sleep(500);
const first = await me();

await drag();
await touch('touchEnd');
await sleep(200);
let now = await got();
check('描いた線が届く', now.draw[0] === 'start' && now.draw.at(-1) === 'end' && now.draw.length > 25, `${now.draw.length} 点`);
check('スマホと同じ色', now.hues.length === 1 && now.hues[0] === first.hue, now.hues);

await phone.run(async () => {
  for (let i = 0; i < 90; i++) {
    const a = 25 * Math.cos(i / 4);
    dispatchEvent(new DeviceMotionEvent('devicemotion', { acceleration: { x: a, y: 0, z: 0 }, accelerationIncludingGravity: { x: a, y: 9.81, z: 0 }, rotationRate: { alpha: 0, beta: 0, gamma: 0 }, interval: 16 }));
    await new Promise((done) => setTimeout(done, 16));
  }
});
check('振ると届く', (await got()).shake > 20, `${(await got()).shake} 回`);

await sleep(4500);
now = await got();
check('声が届き、終わりも届く', now.voice.some((v) => v > 0) && now.voice.includes(0), `${now.voice.length} 回`);

await drag(); // 指を置いたまま、スクリーンを開き直す
await openScreen();
await drag();
await sleep(300);
check('描いている途中でスクリーンを開いても、線が出る', (await strokes()) > 0);
await touch('touchEnd');

server!.kill();
await sleep(1500);
check('切れたことが分かる', (await status())!.includes('Connecting'), await status());
await startServer();
await sleep(6500);
const again = await me();
check('サーバーが再起動しても、同じ人・同じ色で戻る', again.id === first.id && again.hue === first.hue, again.hue);
const before = (await got()).draw.length;
await drag();
await touch('touchEnd');
await sleep(300);
now = await got();
check('戻ったあとも描ける', now.draw.length > before + 25 && now.hues.length === 1 && now.hues[0] === first.hue, `${now.draw.length - before} 点`);

check('スマホの画面にエラーがない', !phone.errors.size, [...phone.errors]);
const real = [...screen.errors].filter((e) => !/AudioContext/.test(e)); // 音は最初の操作まで鳴らせない、という警告は正常
check('スクリーンにエラーがない', !real.length, real);
await phone.close();
await screen.close();
process.exit(failed ? 1 : 0);
