// 層をまたぐ import を止める。VS Code が層ごとに import してよい先を lint で決めているのと同じ考え。
// 各パッケージが import してよい durun-os のパッケージと外のモジュールを表に書き、ほかを見つけたら落とす。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * パッケージのディレクトリ → import してよい durun-os のパッケージと、外のモジュール。node: は node:* と書く。
 * typesOnly のパッケージは import type / export type でだけ読んでよい（サーバー側が画面の実装を取り込まないため）。
 */
const RULES = {
  sdk: { packages: ['ui'], external: [] },
  ui: { packages: [], external: ['preact'] },
  system: { packages: ['sdk'], external: [] },
  shell: { packages: ['system', 'sdk'], external: ['preact'] },
  server: { packages: ['claude-link', 'sdk'], typesOnly: ['sdk'], external: ['node-pty', 'node:*'] },
  'claude-link': { packages: ['sdk'], typesOnly: ['sdk'], external: ['@anthropic-ai/claude-agent-sdk', 'node:*'] },
  'hosts/electron': { packages: ['sdk', 'system', 'shell', 'server', 'apps/*'], external: ['electron', 'node:*'] },
  // 端末の葉だけが xterm.js で描く。ほかのアプリは sdk の部品で描く。
  'apps/terminal': { packages: ['sdk'], external: ['preact', '@xterm/xterm', '@xterm/addon-fit'] },
  'apps/*': { packages: ['sdk'], external: ['preact'] },
};

const packageDirs = () => {
  const dirs = new Set();
  for (const key of Object.keys(RULES)) {
    if (!key.endsWith('/*')) dirs.add(key);
    else for (const d of readdirSync(join(ROOT, key.slice(0, -2)))) if (statSync(join(ROOT, key.slice(0, -2), d)).isDirectory()) dirs.add(`${key.slice(0, -2)}/${d}`);
  }
  return [...dirs];
};

const nameToDir = new Map(
  packageDirs().map((d) => {
    const name = JSON.parse(readFileSync(join(ROOT, d, 'package.json'), 'utf8')).name;
    return [name, d];
  }),
);

const ruleOf = (dir) => RULES[dir] ?? RULES[`${dir.split('/')[0]}/*`];
const matches = (pattern, value) => (pattern.endsWith('/*') || pattern.endsWith(':*') ? value.startsWith(pattern.slice(0, -1)) : value === pattern);

// 調べるのは src と test。ビルドのスクリプトは道具なので、表の外に置く。
const sources = (dir) =>
  ['src', 'test'].flatMap((sub) => {
    const base = join(ROOT, dir, sub);
    if (!existsSync(base)) return [];
    return readdirSync(base, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && /\.(ts|tsx|mjs)$/.test(e.name))
      .map((e) => join(e.parentPath, e.name));
  });

const TYPE_ONLY = /^[\s;]*(?:import|export)\s+type\s/;
const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/gm;

/** 1 つの import が、そのパッケージに許されているか。許されていなければ理由を返す。 */
const judge = (dir, file, spec, statement, rule = ruleOf(dir)) => {
  if (spec.startsWith('.')) {
    const target = relative(ROOT, resolve(dirname(file), spec)).split(sep).join('/');
    return target.startsWith(`${dir}/`) ? undefined : `${spec} はパッケージ ${dir} の外を指している。パッケージ名で import する`;
  }
  const pkg = [...nameToDir.entries()].find(([name]) => spec === name || spec.startsWith(`${name}/`));
  if (pkg && !rule.packages.some((p) => matches(p, pkg[1]))) return `${dir} は ${pkg[0]} に依存してはいけない`;
  if (pkg && rule.typesOnly?.includes(pkg[1]) && !TYPE_ONLY.test(statement)) return `${dir} は ${pkg[0]} を型だけで読む（import type）`;
  if (pkg) return undefined;
  if (spec.startsWith('@durun-os/')) return `${spec} という durun-os のパッケージは無い`;
  const base = spec.startsWith('node:') ? spec : spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  if (spec.endsWith('.css')) return `${spec} はパッケージの外の CSS`;
  // テストは Node の組み込み（node:test、node:assert）を使ってよい。
  const inTest = relative(join(ROOT, dir), file).split(sep)[0] === 'test';
  if (inTest && base.startsWith('node:')) return undefined;
  return rule.external.some((p) => matches(p, base)) ? undefined : `${dir} は ${base} を使ってはいけない`;
};

const errors = [];
for (const dir of packageDirs()) {
  // package.json の依存も表と揃える。表に無い依存を足すと、import の検査より先にここで落ちる。
  const deps = Object.keys(JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')).dependencies ?? {});
  for (const name of deps.filter((n) => nameToDir.has(n))) {
    if (!ruleOf(dir).packages.some((p) => matches(p, nameToDir.get(name) ?? ''))) errors.push(`${dir}/package.json: ${dir} は ${name} に依存してはいけない`);
  }
  for (const file of sources(dir)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const why = judge(dir, file, spec, m[0]);
      if (why) errors.push(`${relative(ROOT, file)}: ${why}`);
    }
  }
}

if (errors.length) {
  console.error(`層をまたぐ import が ${errors.length} 件あります（表は scripts/check-deps.mjs の RULES）:\n${errors.join('\n')}`);
  process.exit(1);
}
console.log(`依存の向き: ${nameToDir.size} パッケージ、問題なし`);
