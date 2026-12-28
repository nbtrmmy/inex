import { defineConfig } from 'vite';

// スマホ(/input)とスクリーン(/display)の 2 ページを dist/ に作る。配るのは server/index.ts
export default defineConfig({
  root: 'client',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: { input: ['client/input/index.html', 'client/display/index.html'] },
  },
});
