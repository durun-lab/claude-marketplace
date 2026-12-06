import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeConfigDir, findTranscript, type PlatformEnv, projectDirName, resolveClaudeExecutable, transcriptPathFor } from '../src/platform.ts';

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
