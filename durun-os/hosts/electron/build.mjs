// Electron のホストを dist/ にまとめる。画面は各パッケージが import した CSS を renderer.css に集める。
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
mkdirSync(out, { recursive: true });
const common = { bundle: true, sourcemap: false, logLevel: 'warning', absWorkingDir: here };
await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: join(out, 'main.js'), platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload.ts'], outfile: join(out, 'preload.js'), platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/entry.ts'], outfile: join(out, 'renderer.js'), platform: 'browser', format: 'iife', jsx: 'automatic', jsxImportSource: 'preact' }),
]);
copyFileSync(join(here, 'src/renderer/index.html'), join(out, 'index.html'));
