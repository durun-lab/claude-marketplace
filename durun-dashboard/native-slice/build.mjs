import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
const common = { bundle: true, sourcemap: false, logLevel: 'warning' };
await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/main.tsx'], outfile: 'dist/renderer.js', platform: 'browser', format: 'iife', jsx: 'automatic', jsxImportSource: 'preact' }),
]);
copyFileSync('src/renderer/index.html', 'dist/index.html');
copyFileSync('src/renderer/style.css', 'dist/style.css');
