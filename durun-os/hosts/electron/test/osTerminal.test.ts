import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { launchOsTerminal, type Spawn } from '../src/main/osTerminal.ts';

const launch = { file: 'C:\\Windows\\system32\\cmd.exe', args: ['/c', 'start', 'wt.exe', '-d', 'E:\\w', 'claude.exe', '--resume', 'abc'], cwd: 'E:\\w', unsetEnv: ['CLAUDECODE'] };

/** spawn の偽物。outcome が spawn なら起動、error なら失敗を知らせる。 */
const fakeSpawn = (outcome: 'spawn' | 'error', got: unknown[]): Spawn =>
  ((file: string, args: string[], opts: unknown) => {
    got.push({ file, args, opts });
    const child = Object.assign(new EventEmitter(), { unref: () => got.push('unref') });
    queueMicrotask(() => (outcome === 'spawn' ? child.emit('spawn') : child.emit('error', new Error('ENOENT'))));
    return child;
  }) as unknown as Spawn;

test('OS の端末は、サーバーが組み立てた中身のまま、切り離して起動する。親のセッションの環境変数は外す', async () => {
  const got: unknown[] = [];
  await launchOsTerminal(launch, { PATH: 'C:\\bin', CLAUDECODE: '1' }, fakeSpawn('spawn', got));
  assert.deepEqual(got, [{ file: launch.file, args: launch.args, opts: { cwd: 'E:\\w', env: { PATH: 'C:\\bin' }, detached: true, stdio: 'ignore' } }, 'unref']);
});

test('起動に失敗したら reject する（呼び手がサーバーに戻させる）', async () => {
  await assert.rejects(launchOsTerminal(launch, {}, fakeSpawn('error', [])), /ENOENT/);
});
