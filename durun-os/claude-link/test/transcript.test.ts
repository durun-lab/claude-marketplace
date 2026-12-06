import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { itemsFromTranscript, readHistory } from '../src/transcript.ts';

// 確かめたことの表にあるキーの形で作った見本。実物の会話は写さない。
const at = (s: number): string => new Date(Date.UTC(2026, 11, 6, 0, 0, s)).toISOString();
const LINES = [
  { type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(1), message: { role: 'user', content: 'こんにちは' } },
  { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(2), message: { id: 'msg_1', role: 'assistant', content: [{ type: 'thinking', thinking: '考える' }] } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'a1', timestamp: at(3), message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { path: 'x' } }] } },
  { type: 'user', uuid: 'r1', parentUuid: 'a2', timestamp: at(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
  { type: 'assistant', uuid: 's1', parentUuid: 'r1', isSidechain: true, timestamp: at(5), message: { id: 'msg_side', content: [{ type: 'text', text: 'サブ' }] } },
  { type: 'assistant', uuid: 'a3', parentUuid: 'r1', timestamp: at(6), message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'はい' }] } },
];
const text = (lines: unknown[]): string => `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;

test('葉から親をたどった 1 本を、同じメッセージの行をまとめて項目にする', () => {
  const { items, unreadable } = itemsFromTranscript(text(LINES));
  assert.equal(unreadable, 0);
  assert.deepEqual(
    items.map((i) => [i.seq, i.id, i.kind]),
    [
      [0, 'u1', 'user'],
      [1, 'msg_1', 'assistant'],
      [2, 'r1', 'tool'],
      [3, 'msg_2', 'assistant'],
    ],
  );
  assert.deepEqual(items[1].parts, [
    { type: 'thinking', text: '考える' },
    { type: 'toolUse', id: 't1', name: 'Read', input: { path: 'x' } },
  ]);
  assert.deepEqual(items[0].sender, { kind: 'human' });
  assert.equal(items[0].at, Date.parse(at(1)));
});

test('枝分かれは最後の行の枝を選ぶ', () => {
  const branch = { type: 'user', uuid: 'u2', parentUuid: 'u1', timestamp: at(7), message: { content: '別の枝' } };
  const { items } = itemsFromTranscript(text([...LINES, branch]));
  assert.deepEqual(
    items.map((i) => i.id),
    ['u1', 'u2'],
  );
});

test('読めない行は数え、compact の要約は境界として出す', () => {
  const summary = { type: 'user', uuid: 'c1', parentUuid: 'a3', isCompactSummary: true, timestamp: at(8), message: { content: '要約' } };
  const { items, unreadable } = itemsFromTranscript(`${text([...LINES, summary])}{壊れた行\n`);
  assert.equal(unreadable, 1);
  assert.equal(items.at(-1)?.kind, 'compact');
});

test('裏で足す文脈（attachment）と内部の system の行は出さず、知らない種類の行は unknown で残す', () => {
  const extra = [
    { type: 'attachment', uuid: 'x1', parentUuid: 'a3', timestamp: at(7), attachment: { type: 'date' } },
    { type: 'system', subtype: 'stop_hook_summary', uuid: 'x2', parentUuid: 'x1', timestamp: at(8) },
    { type: 'novel-kind', uuid: 'x3', parentUuid: 'x2', timestamp: at(9) },
  ];
  const { items } = itemsFromTranscript(text([...LINES, ...extra]));
  assert.deepEqual(
    items.map((i) => [i.id, i.kind]),
    [
      ['u1', 'user'],
      ['msg_1', 'assistant'],
      ['r1', 'tool'],
      ['msg_2', 'assistant'],
      ['x3', 'unknown'],
    ],
  );
});

test('readHistory は末尾のページを返し、before で古い分を読む', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'transcript-'));
  const path = join(dir, 's.jsonl');
  writeFileSync(path, text(LINES));
  const tail = await readHistory(path, { limit: 2 });
  assert.deepEqual(
    tail.items.map((i) => i.seq),
    [2, 3],
  );
  assert.equal(tail.hasMore, true);
  const older = await readHistory(path, { before: 2, limit: 5 });
  assert.deepEqual(
    older.items.map((i) => i.seq),
    [0, 1],
  );
  assert.equal(older.hasMore, false);
  assert.deepEqual(await readHistory(join(dir, 'none.jsonl')), { items: [], hasMore: false, unreadable: 0 });
});
