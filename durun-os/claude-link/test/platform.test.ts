import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  claudeConfigDir,
  findTranscript,
  isSameProcess,
  killProcessTree,
  type PlatformEnv,
  processStartTime,
  projectDirName,
  resolveClaudeExecutable,
  resolveTranscriptPath,
  runCommand,
  stripParentSessionEnv,
  transcriptPathFor,
  isolationProblem,
} from '../src/platform.ts';

const win: PlatformEnv = { os: 'win32', env: { PATH: 'C:\\Windows;C:\\Users\\me\\.local\\bin' }, home: 'C:\\Users\\me' };
const mac: PlatformEnv = { os: 'darwin', env: { PATH: '/usr/bin:/Users/me/.local/bin' }, home: '/Users/me' };

test('設定の場所は CLAUDE_CONFIG_DIR が勝ち、無ければホームの .claude', () => {
  assert.equal(claudeConfigDir(win), 'C:\\Users\\me\\.claude');
  assert.equal(claudeConfigDir(mac), '/Users/me/.claude');
  assert.equal(claudeConfigDir({ ...mac, env: { CLAUDE_CONFIG_DIR: '/tmp/c' } }), '/tmp/c');
});

test('会話ログのディレクトリ名は、英数字以外を - に替えて作る', () => {
  assert.equal(projectDirName('E:\\git-repos\\claude-marketplace'), 'E--git-repos-claude-marketplace');
  assert.equal(projectDirName('/Users/me/my.repo'), '-Users-me-my-repo');
});

test('会話ログの場所を OS ごとの区切りで組む', () => {
  assert.equal(transcriptPathFor(win, 'E:\\w', 'abc'), 'C:\\Users\\me\\.claude\\projects\\E--w\\abc.jsonl');
  assert.equal(transcriptPathFor(mac, '/w', 'abc'), '/Users/me/.claude/projects/-w/abc.jsonl');
});

test('作った場所に無ければ、projects の下を探す', () => {
  const real = '/Users/me/.claude/projects/-long-shortened/abc.jsonl';
  const found = findTranscript(mac, '/long', 'abc', (p) => p === real, () => ['-x', '-long-shortened']);
  assert.equal(found, real);
  assert.equal(findTranscript(mac, '/long', 'zzz', () => false, () => ['-x']), undefined);
});

test('PATH の claude を探す。Windows は claude.exe だけを見る', () => {
  assert.equal(resolveClaudeExecutable(win, (p) => p === 'C:\\Users\\me\\.local\\bin\\claude.exe'), 'C:\\Users\\me\\.local\\bin\\claude.exe');
  assert.equal(resolveClaudeExecutable(win, (p) => p.endsWith('claude.cmd')), undefined);
  assert.equal(resolveClaudeExecutable(mac, (p) => p === '/Users/me/.local/bin/claude'), '/Users/me/.local/bin/claude');
  assert.equal(resolveClaudeExecutable({ ...mac, env: {} }, () => true), undefined);
});

test('CLAUDE_CODE_PROJECT_DIR_NAME が勝ち、200 字超は切って hash を付ける', () => {
  assert.equal(projectDirName('/a/b', { CLAUDE_CODE_PROJECT_DIR_NAME: 'fixed' }), 'fixed');
  const long = projectDirName(`/${'a'.repeat(300)}`);
  assert.equal(long.length > 200 && long.length < 215, true);
  assert.equal(long.startsWith(`-${'a'.repeat(199)}-`), true);
  assert.equal(projectDirName(`/${'a'.repeat(300)}`), long);
  assert.notEqual(projectDirName(`/${'a'.repeat(299)}b`), long);
  assert.equal(transcriptPathFor({ ...mac, env: { CLAUDE_CODE_PROJECT_DIR_NAME: 'fx' } }, '/w', 'abc'), '/Users/me/.claude/projects/fx/abc.jsonl');
});

test('会話ログの場所: 記録済みを優先し、フックのパスで上書きしない。worktree の cwd も探す', () => {
  const rec = '/Users/me/.claude/projects/-w/abc.jsonl';
  const hook = '/elsewhere/abc.jsonl';
  assert.equal(resolveTranscriptPath(mac, { cwds: ['/w'], claudeSessionId: 'abc', recorded: rec, hookPath: hook }, () => true), rec);
  const wt = '/Users/me/.claude/projects/-w--wt/abc.jsonl';
  assert.equal(resolveTranscriptPath(mac, { cwds: ['/w', '/w//wt'], claudeSessionId: 'abc', recorded: rec, hookPath: hook }, (p) => p === wt, () => []), wt);
  assert.equal(resolveTranscriptPath(mac, { cwds: ['/w'], claudeSessionId: 'abc', recorded: rec, hookPath: hook }, (p) => p === hook, () => []), hook);
  assert.equal(resolveTranscriptPath(mac, { cwds: ['/w'], claudeSessionId: 'abc', recorded: rec }, () => false, () => []), rec);
});

test('開始時刻が同じなら同じプロセス、PID の再利用なら別', async () => {
  const winRun = async (file: string, args: string[]) => {
    assert.equal(file, 'powershell');
    assert.match(args.join(' '), /Get-Process -Id 42/);
    return '2026-12-06T01:00:00.0000000Z\r\n';
  };
  const t = Date.parse('2026-12-06T01:00:00Z');
  assert.equal(await isSameProcess(win, { pid: 42, startedAtMs: t }, winRun), true);
  assert.equal(await isSameProcess(win, { pid: 42, startedAtMs: t + 60_000 }, winRun), false);
  const macRun = async (file: string, args: string[]) => {
    assert.deepEqual([file, ...args], ['ps', '-o', 'etimes=', '-p', '42']);
    return '   3600\n';
  };
  const nowMs = Date.parse('2026-12-06T10:00:00Z');
  const macStart = nowMs - 3_600_000;
  assert.equal(await isSameProcess(mac, { pid: 42, startedAtMs: macStart }, macRun, () => nowMs), true);
  assert.equal(await isSameProcess(mac, { pid: 42, startedAtMs: macStart - 60_000 }, macRun, () => nowMs), false);
  const dead = async (): Promise<string> => {
    throw new Error('no such process');
  };
  assert.equal(await processStartTime(mac, 42, dead), undefined);
  assert.equal(await isSameProcess(mac, { pid: 42, startedAtMs: macStart }, dead), false);
});

test('木ごとの停止: Windows は taskkill /T /F、Mac はプロセスグループ', async () => {
  const calls: string[][] = [];
  await killProcessTree(win, 7, { run: async (f, a) => (calls.push([f, ...a]), '') });
  assert.deepEqual(calls, [['taskkill', '/PID', '7', '/T', '/F']]);
  const kills: Array<[number, string]> = [];
  await killProcessTree(mac, 7, { kill: (pid, sig) => kills.push([pid, sig]) });
  assert.deepEqual(kills, [[-7, 'SIGKILL']]);
});

test('起動の環境: 親のセッションの値を外す', () => {
  const base = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/old' };
  assert.deepEqual(stripParentSessionEnv(base), { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/old' });
});

test('テストの隔離: 2 つの変数が一時ディレクトリを指していれば通し、本物を指していれば止める', () => {
  const both = { CLAUDE_CONFIG_DIR: '/tmp/t/c', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/tmp/t/s' };
  assert.equal(isolationProblem({ ...mac, env: both }), undefined);
  assert.match(isolationProblem({ ...mac, env: { CLAUDE_CONFIG_DIR: '/tmp/t/c' } }) ?? '', /CLAUDE_SECURESTORAGE_CONFIG_DIR/);
  assert.match(isolationProblem({ ...mac, env: { ...both, CLAUDE_CONFIG_DIR: '/Users/me/.claude' } }) ?? '', /本物/);
  assert.match(isolationProblem({ ...mac, env: { ...both, CLAUDE_SECURESTORAGE_CONFIG_DIR: '/Users/me/.claude/x' } }) ?? '', /本物/);
  // Windows は大文字小文字を区別しない。
  const winIso: PlatformEnv = { os: 'win32', env: { CLAUDE_CONFIG_DIR: 'C:\\USERS\\A\\.Claude', CLAUDE_SECURESTORAGE_CONFIG_DIR: 'C:\\t\\s' }, home: 'C:\\Users\\a' };
  assert.match(isolationProblem(winIso) ?? '', /本物/);
  // リンクで本物を指していても見抜く。
  const link = (x: string): string => (x === '/tmp/link' ? '/Users/me/.claude' : x);
  assert.match(isolationProblem({ ...mac, env: { ...both, CLAUDE_CONFIG_DIR: '/tmp/link' } }, link) ?? '', /本物/);
});

test('runCommand は非同期に標準出力を返す', async () => {
  assert.equal(await runCommand(process.execPath, ['-e', 'process.stdout.write("ok")']), 'ok');
});
