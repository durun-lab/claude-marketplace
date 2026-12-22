// 開発のときだけ使う、アプリごとの ESM のビルドと見張り。preact と sdk はビルドに含めず、import map で画面の 1 つのコピーを指す。
// 出力は dist/apps/<ディレクトリ名>/index.js（と index.css）。ビルドが成功するたびに built.json を書き、ホストがそれを見て画面へ知らせる。
import { build, context, type BuildOptions, type Plugin } from 'esbuild';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENDOR } from './src/main/devAssets.ts';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..', '..');
const SHARED = Object.keys(VENDOR);
const common: BuildOptions = { bundle: true, sourcemap: false, logLevel: 'warning', format: 'esm', platform: 'browser', jsx: 'automatic', jsxImportSource: 'preact' };

export type BuiltInfo = { id: string; version: string; css: boolean };

/** apps/<id>/package.json の exports["."] を入口にする。 */
export const appEntries = (): { id: string; entry: string }[] =>
  readdirSync(join(ROOT, 'apps'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'apps', d.name, 'package.json')))
    .flatMap((d) => {
      const exp = (JSON.parse(readFileSync(join(ROOT, 'apps', d.name, 'package.json'), 'utf8')) as { exports?: Record<string, string> }).exports?.['.'];
      return exp ? [{ id: d.name, entry: join(ROOT, 'apps', d.name, exp) }] : [];
    });

/** preact 3 本と sdk の ESM を作る。sdk が import する CSS は画面が別に読むので捨てる。 */
export const buildVendor = async (dist: string): Promise<void> => {
  // external: ['preact'] は preact/hooks も外してしまうので、素の preact だけを外すプラグインを使う。
  const bare: Plugin = { name: 'bare-preact', setup: (b) => b.onResolve({ filter: /^preact$/ }, (a) => (a.kind === 'import-statement' && a.importer ? { path: 'preact', external: true } : undefined)) };
  const viaPreact = (name: string, source: string, external: boolean): BuildOptions => ({ ...common, stdin: { contents: source, resolveDir: join(ROOT, 'ui'), loader: 'js' }, outfile: join(dist, name), plugins: external ? [bare] : [] });
  await Promise.all([
    build(viaPreact(VENDOR.preact, "export * from 'preact';", false)),
    build(viaPreact(VENDOR['preact/hooks'], "export * from 'preact/hooks';", true)),
    build(viaPreact(VENDOR['preact/jsx-runtime'], "export * from 'preact/jsx-runtime';", true)),
    build({ ...common, entryPoints: [join(ROOT, 'sdk/src/index.ts')], outfile: join(dist, VENDOR['@durun-os/sdk']), external: ['preact', 'preact/hooks', 'preact/jsx-runtime'], loader: { '.css': 'empty' } }),
    build({ ...common, entryPoints: [join(ROOT, 'sdk/src/text.ts')], outfile: join(dist, VENDOR['@durun-os/sdk/text']) }),
  ]);
};

const options = (dist: string, id: string, entry: string): BuildOptions => ({ ...common, entryPoints: [entry], outfile: join(dist, 'apps', id, 'index.js'), external: SHARED });

/** built.json は一時ファイルに書いて置き換える。ホストが書きかけを読まないように。 */
const writeBuilt = (dist: string, id: string): void => {
  const dir = join(dist, 'apps', id);
  const info: BuiltInfo = { id, version: String(Date.now()), css: existsSync(join(dir, 'index.css')) };
  writeFileSync(join(dir, 'built.tmp'), JSON.stringify(info));
  renameSync(join(dir, 'built.tmp'), join(dir, 'built.json'));
};

/** アプリを 1 つ、ESM に 1 度だけビルドする。 */
export const buildApp = async (dist: string, id: string, entry: string): Promise<void> => {
  mkdirSync(join(dist, 'apps', id), { recursive: true });
  await build(options(dist, id, entry));
  writeBuilt(dist, id);
};

/** vendor と全部のアプリを作り、アプリのソースを見張って、変わったアプリをビルドし直す。返り値で止める。 */
export const watchApps = async (dist: string): Promise<() => Promise<void>> => {
  await buildVendor(dist);
  const contexts = await Promise.all(
    appEntries().map(async ({ id, entry }) => {
      mkdirSync(join(dist, 'apps', id), { recursive: true });
      const ctx = await context({
        ...options(dist, id, entry),
        plugins: [{ name: 'built', setup: (b) => b.onEnd((r) => void (r.errors.length === 0 && writeBuilt(dist, id))) }],
      });
      await ctx.rebuild().catch(() => undefined);
      await ctx.watch();
      return ctx;
    }),
  );
  return async () => void (await Promise.all(contexts.map((c) => c.dispose())));
};
