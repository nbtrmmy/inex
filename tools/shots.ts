// 見た目を撮る: node tools/shots.ts --out /path/to/folder --scenes slow,fast,draw50
//   --port 3000 … サーバー(TUNNEL=none npm start でよい) / --at 500,1000 … 撮る時刻(ms) / --query bloom=0 … 画面の設定
import fs from 'node:fs';
import path from 'node:path';
import { readArgs } from '../scripts/args.ts';
import { openChrome } from './chrome.ts';
import { playScene } from './scenes.ts';

const args = readArgs({ port: '3000', out: 'shots', scenes: 'slow,fast,rest,release,drop,up,loop,corner,back,draw50', at: '', query: '' });
const usual: Record<string, string> = { release: '900,1700,2100,2800,3600', drop: '500,650,800,1000,1500', up: '500,700,1000,1500,2100' };

fs.mkdirSync(args.out, { recursive: true });
const chrome = await openChrome();
for (const scene of args.scenes.split(',')) {
  const at = (args.at || usual[scene] || '500,1000,1500,2000').split(',').map(Number);
  await chrome.open(`http://127.0.0.1:${args.port}/display?demo=1&${args.query}`);
  await chrome.run(playScene, scene);
  const shots = await chrome.run(async (times) => {
    const start = performance.now(),
      out: string[] = [];
    while (out.length < times.length) {
      await new Promise(requestAnimationFrame);
      if (performance.now() - start >= times[out.length]) out.push(globalThis.inex.canvas.toDataURL('image/jpeg', 0.92));
    }
    return out;
  }, at);
  shots.forEach((shot, i) => fs.writeFileSync(path.join(args.out, `${scene}-${String(at[i]).padStart(4, '0')}.jpg`), Buffer.from(shot.split(',')[1], 'base64')));
  console.log(scene, 'を撮りました');
}
console.log(chrome.errors.size ? `ページのエラー:\n${[...chrome.errors].join('\n')}` : 'ページのエラー: なし');
await chrome.close();
