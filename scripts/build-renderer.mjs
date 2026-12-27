// 把渲染进程的 ES Module 源码连同 marked / highlight.js / dompurify
// 一起打成单文件，保证应用完全离线可用（不依赖任何 CDN）。
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  absWorkingDir: ROOT,
  entryPoints: ['src/renderer/js/main.js'],
  outfile: 'src/renderer/dist/app.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['chrome128'],
  minify: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
