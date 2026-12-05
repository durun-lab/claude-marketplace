// このブランチのサーバーを、本物の状態から切り離して 7338 で立て、縦切りをそこへつないで起動する。
// CLAUDE_CONFIG_DIR も分けるので、~/.claude/agents のワークフローや、本物のセッションには触らない。
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

export const SANDBOX = join(process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, 'tmp') : tmpdir(), 'durun-slice-sandbox');
export const PORT = '7338';
const dirs = { data: join(SANDBOX, 'data'), claude: join(SANDBOX, 'claude'), user: join(SANDBOX, 'user') };

if (import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}`) {
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  mkdirSync(join(dirs.claude, 'sessions'), { recursive: true });
  const env = { ...process.env, DURUN_DASHBOARD_PORT: PORT, DURUN_DASHBOARD_DATA_DIR: dirs.data, CLAUDE_CONFIG_DIR: dirs.claude };
  const server = spawn(process.execPath, [join('..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  server.stdout.on('data', (b) => {
    process.stdout.write(`[server] ${b}`);
    if (!String(b).includes('durun-dashboard: http')) return;
    const electron = createRequire(import.meta.url)('electron');
    const app = spawn(electron, ['.'], { env: { ...env, SLICE_USER_DATA: dirs.user }, stdio: 'inherit' });
    app.on('exit', (code) => {
      server.kill();
      process.exit(code ?? 0);
    });
  });
  server.on('exit', (code) => {
    console.error(`サーバーが終わりました（${code}）`);
    process.exit(1);
  });
}
