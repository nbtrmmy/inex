import path from 'node:path';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');

// client/ を dist/ にまとめる。watch なら、最初の 1 回が終わったら返り、そのあとも変更を見張る
export async function buildClient({ watch = false } = {}) {
  const result = await build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn', build: { watch: watch ? {} : null } });
  if ('on' in result) {
    await new Promise<void>((done) => {
      result.on('event', (event) => {
        if (event.code === 'ERROR') console.error('画面を作れませんでした:', event.error.message);
        if (event.code === 'BUNDLE_END') console.log(`画面を作りました(${event.duration}ms)`);
        if (event.code === 'END' || event.code === 'ERROR') done();
      });
    });
  }
  return path.join(root, 'dist');
}
