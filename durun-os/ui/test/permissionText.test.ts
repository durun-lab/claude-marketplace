import assert from 'node:assert/strict';
import { test } from 'node:test';
import { permissionPoint, permissionText } from '../src/permission/index.ts';

test('コマンドは改行の印を残して 1 行にし、広げた所には入力の全部を出す', () => {
  assert.deepEqual(permissionPoint('Bash', { description: '掃除', command: 'pnpm test\n  rm -rf dist' }), { line: 'pnpm test ⏎ rm -rf dist', detail: 'command: pnpm test\n  rm -rf dist\ndescription: 掃除' });
});

test('改行として実行される文字は、どれも改行の印にする', () => {
  for (const br of ['\r', '\u2028', '\u2029', '\r\n']) {
    const d = permissionPoint('PowerShell', { command: `Write-Output one${br}Write-Output two` });
    assert.equal(d?.line, 'Write-Output one ⏎ Write-Output two');
    assert.equal(d?.detail, 'command: Write-Output one\nWrite-Output two');
  }
});

test('並びを偽る文字と見えない文字は、行にも広げた所にも見える形で出す', () => {
  const d = permissionPoint('Bash', { command: 'echo \u202Efdp.exe\u200B', description: 'a\u2066b' });
  assert.equal(d?.line, 'echo \\u202Efdp.exe\\u200B');
  assert.equal(d?.detail, 'command: echo \\u202Efdp.exe\\u200B\ndescription: a\\u2066b');
});

test('サンドボックスの外で動かすコマンドは、行にそう出す', () => {
  assert.equal(permissionPoint('Bash', { command: 'ls', dangerouslyDisableSandbox: true })?.line, '（サンドボックスの外）ls');
});

test('ファイルはパス、検索は語と場所を要点にする', () => {
  assert.equal(permissionPoint('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' })?.line, '/w/a.ts');
  assert.equal(permissionPoint('Grep', { pattern: 'token', path: '/w' })?.line, 'token  /w');
});

test('書き込む中身の行数を添える。中身が空でも、読むだけのツールとは分ける', () => {
  const lines = (tool: string, input: object): number | undefined => permissionPoint(tool, { file_path: '/a', notebook_path: '/a', ...input })?.bodyLines;
  assert.equal(lines('Write', { content: 'a\nb\n' }), 2);
  assert.equal(lines('Write', { content: '' }), 0);
  assert.equal(lines('Edit', { old_string: 'a\nb', new_string: 'c' }), 1);
  assert.equal(lines('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b\rc' }, { old_string: 'd', new_string: 'e' }] }), 3);
  assert.equal(lines('NotebookEdit', { edit_mode: 'delete' }), 0);
  assert.equal(lines('Read', {}), undefined);
  assert.equal(permissionPoint('Bash', { command: 'ls' })?.bodyLines, undefined);
});

test('知らないツールと、要点の値が無い入力は、要点を出さない', () => {
  assert.equal(permissionPoint('mcp__slack__send_message', { text: 'x' }), undefined);
  assert.equal(permissionPoint('ExitPlanMode', { plan: 'x' }), undefined);
  assert.equal(permissionPoint('constructor', { command: 'x' }), undefined);
  assert.equal(permissionPoint('Bash', { command: '  ' }), undefined);
  assert.equal(permissionPoint('Bash', null), undefined);
});

test('要点を取り出せないツールは、入力の全部を 1 行と広げた所の両方に、見える形で出す', () => {
  assert.deepEqual(permissionText('mcp__slack__send_message', { channel: 'c', text: 'a\n\u202Eb' }), { line: '{"channel":"c","text":"a\\n\\u202Eb"}', detail: 'channel: c\ntext: a\n\\u202Eb' });
  assert.deepEqual(permissionText('x', ['a']), { line: '["a"]', detail: '[\n  "a"\n]' });
  assert.deepEqual(permissionText('Bash', { command: '  ', timeout: 1 }), { line: '{"command":"  ","timeout":1}', detail: 'command:   \ntimeout: 1' });
  for (const none of [undefined, null, {}]) assert.equal(permissionText('x', none).line, '入力なし');
});

test('要点を取り出せないツールでも、書き込む中身があれば行数を添える。取り出せるツールは要点を使う', () => {
  assert.equal(permissionText('mcp__fs__write_file', { path: '/a', content: 'a\nb' }).bodyLines, 2);
  assert.deepEqual(permissionText('Bash', { command: 'ls' }), permissionPoint('Bash', { command: 'ls' }));
});
