// OS の端末を、前面にいるホストのメインから起動する。
// Windows は前面のプロセスから起動したときだけ、開いた窓が前に出る（裏のサーバーから起動すると、タスクバーで点滅するだけになる）。
// VS Code の「外部ターミナルで開く」もメインのプロセスから `cmd /c start` で起動している。コマンドの中身はサーバーが組み立てる。
import { spawn } from 'node:child_process';
import type { OsTerminalLaunch } from '@durun-os/server/protocol';

export type Spawn = typeof spawn;

/** 起動の中身を切り離して起動する。ホストを閉じても端末は残る。起動に失敗したら reject。 */
export const launchOsTerminal = (launch: OsTerminalLaunch, env: NodeJS.ProcessEnv = process.env, run: Spawn = spawn): Promise<void> =>
  new Promise((resolve, reject) => {
    const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !launch.unsetEnv.includes(key)));
    const child = run(launch.file, launch.args, { cwd: launch.cwd, env: kept, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
