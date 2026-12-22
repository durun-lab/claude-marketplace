import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, Pending } from '@durun-os/sdk';
import { asksOf, describe } from '../src/permission.ts';

const conversation = (pending: Pending[], answer: Conversation['can']['answer'] = true): Conversation => ({ id: 'c1', pending, can: { answer } }) as Conversation;
const permission = (id: string, tool: string, input: unknown): Pending => ({ id, kind: 'permission', tool, input });

test('コマンドは改行の印を残して 1 行にし、広げた所には入力の全部を出す', () => {
  assert.deepEqual(describe('Bash', { description: '掃除', command: 'pnpm test\n  rm -rf dist' }), { line: 'pnpm test ⏎ rm -rf dist', detail: 'command: pnpm test\n  rm -rf dist\ndescription: 掃除' });
});

test('改行として実行される文字は、どれも改行の印にする', () => {
  for (const br of ['\r', '\u2028', '\u2029', '\r\n']) {
    const d = describe('PowerShell', { command: `Write-Output one${br}Write-Output two` });
    assert.equal(d?.line, 'Write-Output one ⏎ Write-Output two');
    assert.equal(d?.detail, 'command: Write-Output one\nWrite-Output two');
  }
});

test('並びを偽る文字と見えない文字は、行にも広げた所にも見える形で出す', () => {
  const d = describe('Bash', { command: 'echo \u202Efdp.exe\u200B', description: 'a\u2066b' });
  assert.equal(d?.line, 'echo \\u202Efdp.exe\\u200B');
  assert.equal(d?.detail, 'command: echo \\u202Efdp.exe\\u200B\ndescription: a\\u2066b');
});

test('サンドボックスの外で動かすコマンドは、行にそう出す', () => {
  assert.equal(describe('Bash', { command: 'ls', dangerouslyDisableSandbox: true })?.line, '（サンドボックスの外）ls');
});

test('ファイルはパス、検索は語と場所を要点にする', () => {
  assert.equal(describe('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' })?.line, '/w/a.ts');
  assert.equal(describe('Grep', { pattern: 'token', path: '/w' })?.line, 'token  /w');
});

test('書き込む中身の行数を添える。中身が空でも、読むだけのツールとは分ける', () => {
  const lines = (tool: string, input: object): number | undefined => describe(tool, { file_path: '/a', notebook_path: '/a', ...input })?.bodyLines;
  assert.equal(lines('Write', { content: 'a\nb\n' }), 2);
  assert.equal(lines('Write', { content: '' }), 0);
  assert.equal(lines('Edit', { old_string: 'a\nb', new_string: 'c' }), 1);
  assert.equal(lines('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b\rc' }, { old_string: 'd', new_string: 'e' }] }), 3);
  assert.equal(lines('NotebookEdit', { edit_mode: 'delete' }), 0);
  assert.equal(lines('Read', {}), undefined);
  assert.equal(describe('Bash', { command: 'ls' })?.bodyLines, undefined);
});

test('知らないツールと、要点の値が無い入力は、要点を出さない', () => {
  assert.equal(describe('mcp__slack__send_message', { text: 'x' }), undefined);
  assert.equal(describe('ExitPlanMode', { plan: 'x' }), undefined);
  assert.equal(describe('constructor', { command: 'x' }), undefined);
  assert.equal(describe('Bash', { command: '  ' }), undefined);
  assert.equal(describe('Bash', null), undefined);
});

test('質問と要点を出せない確認は除き、残りを届いた順に出す', () => {
  const c = conversation([permission('p1', 'Bash', { command: 'ls' }), { id: 'q1', kind: 'question', questions: [] }, permission('p2', 'mcp__x__y', {}), permission('p3', 'Read', { file_path: '/a' })]);
  assert.deepEqual(asksOf(c).map((a) => [a.id, a.tool, a.line]), [['p1', 'Bash', 'ls'], ['p3', 'Read', '/a']]);
  assert.deepEqual(asksOf(undefined), []);
});

test('答えられないときは理由を持つ', () => {
  const [ask] = asksOf(conversation([permission('p1', 'Bash', { command: 'ls' })], { no: '引き継ぎの途中です' }));
  assert.equal(ask?.no, '引き継ぎの途中です');
});
