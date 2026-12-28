// 1 コマの重さを測る(画面の更新の制限を外して、速さの限界を見る)。ほかに重いものを動かさずに使う。60 回/秒 = 16.7ms
//   node tools/frame-time.ts --scenes idle,draw1,draw50,voice30,shake50,mix50,all50
//   場面のあとに画面の設定も書ける: --scenes "draw50,draw50?reflect=0"   --cpu 1 … 重い関数も出す
import { setTimeout as sleep } from 'node:timers/promises';
import { readArgs } from '../scripts/args.ts';
import { openChrome } from './chrome.ts';
import { playScene } from './scenes.ts';

const args = readArgs({ port: '3000', scenes: 'idle,draw1,draw50,voice30,shake50,mix50,all50', cpu: '' });
const chrome = await openChrome({ flags: ['--disable-gpu-vsync', '--disable-frame-rate-limit'] });
for (const job of args.scenes.split(',')) {
  const [scene, query = ''] = job.split('?');
  await chrome.open(`http://127.0.0.1:${args.port}/display?demo=1&fps=1000&${query}`);
  await chrome.run(playScene, scene);
  await sleep(3500); // 煙や線がたまるまで待つ
  if (args.cpu) {
    await chrome.send('Profiler.setSamplingInterval', { interval: 200 });
    await chrome.send('Profiler.start');
  }
  const { frame, slow } = await chrome.run(async () => {
    const gaps: number[] = [];
    let last = await new Promise(requestAnimationFrame);
    for (const start = last; last - start < 2500; ) {
      const now = await new Promise(requestAnimationFrame);
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return { frame: gaps[gaps.length >> 1], slow: gaps[Math.floor(gaps.length * 0.95)] };
  });
  console.log(job.padEnd(28), `${frame.toFixed(1)} ms(95% は ${slow.toFixed(1)} ms 以内)`, JSON.stringify(await chrome.run(() => globalThis.inex.stats())));
  if (!args.cpu) continue;
  const { profile } = await chrome.send('Profiler.stop');
  const names = new Map<number, string>(profile.nodes.map((n: any) => [n.id, `${n.callFrame.functionName || '(名前なし)'} :${n.callFrame.lineNumber + 1}`])),
    spent = new Map<string, number>();
  let total = 0;
  profile.samples.forEach((id: number, i: number) => {
    const name = names.get(id)!;
    spent.set(name, (spent.get(name) ?? 0) + profile.timeDeltas[i]);
    total += profile.timeDeltas[i];
  });
  for (const [name, time] of [...spent].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log('   ', `${((time / total) * 100).toFixed(1)}%`.padStart(6), name);
}
console.log(chrome.errors.size ? `ページのエラー:\n${[...chrome.errors].join('\n')}` : 'ページのエラー: なし');
await chrome.close();
