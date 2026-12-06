// サーバーを立て、立ち上がったら Electron のホストを起動する。ホストを閉じたらサーバーも止める。
// --sandbox では、データと CLAUDE_CONFIG_DIR を一時ディレクトリに分け、本物のセッションに触らずに試す。
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SANDBOX = join(process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, 'tmp') : tmpdir(), 'durun-os-sandbox');
export const SANDBOX_PORT = '7341';

const sandboxEnv = () => {
  const dirs = { DURUN_OS_DATA_DIR: join(SANDBOX, 'data'), CLAUDE_CONFIG_DIR: join(SANDBOX, 'claude'), DURUN_OS_USER_DATA: join(SANDBOX, 'user') };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  mkdirSync(join(dirs.CLAUDE_CONFIG_DIR, 'sessions'), { recursive: true });
  // 資格情報の置き場所も sandbox に向け、人間のいつものログインを読まない。設定と同じ場所にして、sandbox でのサインインを保つ。
  return { ...dirs, CLAUDE_SECURESTORAGE_CONFIG_DIR: dirs.CLAUDE_CONFIG_DIR, DURUN_OS_PORT: SANDBOX_PORT };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = { ...process.env, ...(process.argv.includes('--sandbox') ? sandboxEnv() : {}) };
  // DURUN_OS_DEV=1 のときだけ、アプリごとの ESM を作って見張る。ホストは built.json の更新を見て画面へ知らせる。
  const stopWatch = env.DURUN_OS_DEV === '1' ? await (await import('../hosts/electron/appBuild.ts')).watchApps(join(ROOT, 'hosts/electron/dist')) : undefined;
  const launch = () => {
    const electron = createRequire(join(ROOT, 'hosts/electron/package.json'))('electron');
    const host = spawn(electron, [join(ROOT, 'hosts/electron')], { env, stdio: 'inherit' });
    host.on('exit', async (code) => {
      server.kill();
      await stopWatch?.();
      process.exit(code ?? 0);
    });
  };
  const server = spawn(process.execPath, [join(ROOT, 'server/src/main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  server.stdout.on('data', (b) => {
    process.stdout.write(`[server] ${b}`);
    if (String(b).includes('durun-os server:')) launch();
  });
  server.on('exit', (code) => {
    if (code) console.error(`サーバーが終わりました（${code}）`);
  });
}
