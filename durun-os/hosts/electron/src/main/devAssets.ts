// 開発のときだけ使う、アプリの ESM とシングルトンの置き場。index.html に import map を差し込む。
import { createHash } from 'node:crypto';

/** import map の左辺 → dist からの置き場。アプリはこれらをビルドに含めず、画面と同じ 1 つのコピーを読む（JupyterLab の singleton と同じ考え）。 */
export const VENDOR = {
  preact: 'vendor/preact.js',
  'preact/hooks': 'vendor/hooks.js',
  'preact/jsx-runtime': 'vendor/jsx-runtime.js',
  '@durun-os/sdk': 'vendor/sdk.js',
  '@durun-os/sdk/text': 'vendor/sdk-text.js',
} as const;

export const importMapJson = (): string => JSON.stringify({ imports: Object.fromEntries(Object.entries(VENDOR).map(([name, file]) => [name, `/${file}`])) });

/** 画面の CSP は inline のスクリプトを許さないので、import map のハッシュだけを許可する。 */
export const devIndexHtml = (html: string): string => {
  const json = importMapJson();
  const hash = createHash('sha256').update(json).digest('base64');
  return html.replace("default-src 'self';", `default-src 'self'; script-src 'self' 'sha256-${hash}';`).replace('<link rel="stylesheet"', `<script type="importmap">${json}</script>\n  <link rel="stylesheet"`);
};
