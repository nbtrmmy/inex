// 音を測る(耳で聞く代わりに、割れていないか・人数で大きくなりすぎないかを見る): node tools/sound.ts --scenes idle,draw1,all50
//   山 = いちばん大きい瞬間(0dB 以上は音割れ) / 平均 = 音の大きさ / 低・中・高 = 低い音・風と声・高い音それぞれの平均 / 広がり = 左右の違い(0 = 真ん中だけ, 0.7 = 左右が別々。いつも真ん中の低い音は除く) / 短い音 = 1 秒あたりの数
//   重さ = 音の計算にかかる時間の割合(平均 / 最大)。100% に近づくと、音が途切れる。50% より下に保つ。途切れ = 間に合わなかった長さ(ふつうは 0ms)
//   --ambient 0 … 環境音なしで測る / --wait 8 … 測り始めるまでの秒数(環境音は 6 秒かけて聞こえてくる) / --secs 3 … 測る秒数
//   --port 3000 … サーバー / --wav /path/to/folder … 出てきた音を保存する
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readArgs } from '../scripts/args.ts';
import { openChrome } from './chrome.ts';
import { playScene } from './scenes.ts';

const args = readArgs({ port: '3000', scenes: 'idle,draw1,fast,slow,drop,voice1,shake1,draw50,voice30,shake50,mix50,all50', wav: '', ambient: '1', wait: '8', secs: '3' });
const chrome = await openChrome();
let context = '';
chrome.on('WebAudio.contextCreated', (event) => {
  if (event.context.contextType === 'realtime') context = event.context.contextId;
});
await chrome.send('WebAudio.enable');
if (args.wav) fs.mkdirSync(args.wav, { recursive: true });
for (const scene of args.scenes.split(',')) {
  await chrome.open(`http://127.0.0.1:${args.port}/display?demo=1&ambient=${args.ambient}`);
  await chrome.run(() => globalThis.inex.startAudio());
  await sleep(Number(args.wait) * 1000); // 残響の準備と、環境音が出てくるのを待つ
  await chrome.run(playScene, scene);
  const loads: number[] = [],
    watch = setInterval(async () => {
      const { realtimeData } = await chrome.send('WebAudio.getRealtimeData', { contextId: context });
      if (realtimeData) loads.push(realtimeData.renderCapacity * 100);
    }, 200);
  const { out, low, mid, high, wide, played, lost, top, wave } = await chrome.run(async (keep, secs) => {
    const probe = globalThis.inex.probeAudio()!,
      rate = 48000,
      sum = { out: 0, low: 0, mid: 0, high: 0 },
      wave: number[] = [];
    let top = 0,
      side = 0,
      n = 0;
    const from = performance.now(),
      before = probe.played(),
      lost = probe.lost() ?? 0;
    // 4096 点(約 85ms)ずつ、重ならないように読む
    for (let next = from; performance.now() - from < secs * 1000; next += (4096 / rate) * 1000) {
      await new Promise((done) => setTimeout(done, Math.max(0, next - performance.now())));
      for (const key of ['out', 'low', 'mid', 'high'] as const) {
        const [left, right] = probe[key]();
        left.forEach((l, i) => {
          const r = right[i];
          sum[key] += (l * l + r * r) / 2;
          if (key === 'mid' || key === 'high') side += ((l - r) * (l - r)) / 4;
          if (key !== 'out') return;
          top = Math.max(top, Math.abs(l), Math.abs(r));
          if (keep) wave.push(l, r);
        });
        if (key === 'out') n += left.length;
      }
    }
    const db = (v: number) => 10 * Math.log10(v / n + 1e-12);
    return { out: db(sum.out), low: db(sum.low), mid: db(sum.mid), wide: Math.sqrt(side / Math.max(1e-12, sum.mid + sum.high)), high: db(sum.high), played: (probe.played() - before) / secs, lost: (probe.lost() ?? 0) - lost, top: 20 * Math.log10(top + 1e-6), wave };
  }, Boolean(args.wav), Number(args.secs));
  clearInterval(watch);
  console.log(scene.padEnd(10), `山 ${top.toFixed(1)}dB  平均 ${out.toFixed(1)}dB  低 ${low.toFixed(1)}  中 ${mid.toFixed(1)}  高 ${high.toFixed(1)}  広がり ${wide.toFixed(2)}  短い音 ${played.toFixed(0)}/秒  重さ ${(loads.reduce((a, b) => a + b, 0) / loads.length).toFixed(0)}% / ${Math.max(...loads).toFixed(0)}%  途切れ ${lost}ms`);
  if (!args.wav) continue;
  const file = Buffer.alloc(44 + wave.length * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + wave.length * 2, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(2, 22); // 左右
  file.writeUInt32LE(48000, 24);
  file.writeUInt32LE(192000, 28);
  file.writeUInt16LE(4, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(wave.length * 2, 40);
  wave.forEach((v, i) => file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  fs.writeFileSync(path.join(args.wav, `${scene}.wav`), file);
}
console.log(chrome.errors.size ? `ページのエラー:\n${[...chrome.errors].join('\n')}` : 'ページのエラー: なし');
await chrome.close();
