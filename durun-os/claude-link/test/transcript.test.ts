import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTranscriptReader, listClaudeSessions, readHistory, transcriptEntrypoint } from '../src/transcript.ts';
import type { Line } from '../src/transcript/lines.ts';

type Content = NonNullable<Line['message']>['content'];

// 確かめたことの表にあるキーの形で作った見本。実物の会話は写さない。
const at = (s: number): string => new Date(Date.UTC(2026, 11, 6, 0, 0, s)).toISOString();
const user = (uuid: string, parent: string | null, s: number, content: Content = uuid): Line => ({ type: 'user', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'user', content } });
const asst = (uuid: string, parent: string, s: number, id: string, content: Content): Line => ({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(s), message: { id, role: 'assistant', content } });
const say = (uuid: string, parent: string, s: number, id = `msg_${uuid}`): Line => asst(uuid, parent, s, id, [{ type: 'text', text: uuid }]);
const text = (lines: unknown[]): string => `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
const tmp = (): string => mkdtempSync(join(tmpdir(), 'transcript-'));
const write = (lines: unknown[], raw = ''): string => {
  const path = join(tmp(), 's.jsonl');
  writeFileSync(path, text(lines) + raw);
  return path;
};
const ids = (r: { items: { id: string }[] }): string[] => r.items.map((i) => i.id);

const LINES = [
  user('u1', null, 1, 'こんにちは'),
  asst('a1', 'u1', 2, 'msg_1', [{ type: 'thinking', thinking: '考える' }]),
  asst('a2', 'a1', 3, 'msg_1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { path: 'x' } }]),
  user('r1', 'a2', 4, [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
  { ...say('s1', 'r1', 5, 'msg_side'), isSidechain: true },
  say('a3', 'r1', 6, 'msg_2'),
];

test('葉から親をたどった 1 本を、同じメッセージの行をまとめて項目にする', async () => {
  const r = createTranscriptReader();
  const { items, unreadable } = await r.readHistory(write(LINES));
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

test('枝分かれは最後の行の枝を既定で返し、分かれ目に branches を付け、別の枝を leaf で読める', async () => {
  const path = write([...LINES, user('u2', 'a3', 7, '古い枝'), user('u3', 'a3', 8, '今の枝')]);
  const r = createTranscriptReader();
  const page = await r.readHistory(path);
  assert.deepEqual(ids(page), ['u1', 'msg_1', 'r1', 'msg_2', 'u3']);
  assert.equal(page.items[3].branches, 1);
  assert.equal(page.items[0].branches, undefined);
  const [other] = await r.branches(path, 'msg_2');
  assert.deepEqual({ leaf: other.leaf, preview: other.preview }, { leaf: 'u2', preview: '古い枝' });
  assert.deepEqual(ids(await r.readHistory(path, { leaf: other.leaf })), ['u1', 'msg_1', 'r1', 'msg_2', 'u2']);
});

test('locate は項目の id から、枝の上の位置と直前の行と最後の行の uuid を返す', async () => {
  const path = write([...LINES, user('u2', 'a3', 7, '古い枝'), user('u3', 'a3', 8, '今の枝')]);
  const r = createTranscriptReader();
  assert.deepEqual(await r.locate(path, 'msg_1'), { item: 'msg_1', kind: 'assistant', index: 1, before: 'u1', last: 'a2' });
  assert.deepEqual(await r.locate(path, 'u1'), { item: 'u1', kind: 'user', index: 0, last: 'u1' });
  assert.deepEqual(await r.locate(path), { item: 'u3', kind: 'user', index: 5, before: 'a3', last: 'u3' });
  // 別の枝の項目は、今の枝には無い。leaf を渡せば見える。
  assert.equal(await r.locate(path, 'u2'), undefined);
  assert.equal((await r.locate(path, 'u2', 'u2'))?.index, 5);
  assert.equal((await r.readHistory(path)).total, 5);
});

test('last-prompt の leafUuid が最後の行より後ろにあれば、その葉を今の枝にする', async () => {
  const lines = [...LINES, user('u2', 'a3', 7, '別の枝'), { type: 'last-prompt', lastPrompt: 'x', leafUuid: 'a3' }];
  assert.deepEqual(ids(await createTranscriptReader().readHistory(write(lines))), ['u1', 'msg_1', 'r1', 'msg_2']);
});

test('fork が末尾に足す custom-title（parentUuid を持たない行）は葉にせず、写した会話の最後の項目を今の枝にする', async () => {
  // 実物の fork 先の会話ログ（clear の後の会話を fork した）の行の形を写した見本。
  const lines = [
    { type: 'api-request-route', route: 'x' },
    { ...user('m1', null, 1, '<local-command-caveat>…</local-command-caveat>'), isMeta: true },
    user('c1', 'm1', 2, '<command-name>/clear</command-name>'),
    { type: 'system', subtype: 'local_command', uuid: 's1', parentUuid: 'c1', timestamp: at(3), content: '<local-command-stdout></local-command-stdout>' },
    user('u1', 's1', 4, '「了解」とだけ答えてください。'),
    { type: 'attachment', uuid: 't1', parentUuid: 'u1', timestamp: at(5), attachment: {} },
    say('a1', 't1', 6, 'msg_A'),
    { type: 'atis-latch' },
    { type: 'custom-title', sessionId: 'x', customTitle: '題（分岐）', uuid: 'ct', timestamp: at(7) },
  ];
  const r = createTranscriptReader();
  const path = write(lines);
  assert.equal((await r.readHistory(path)).items.at(-1)?.id, 'msg_A');
  assert.deepEqual(await r.locate(path), { item: 'msg_A', kind: 'assistant', index: 5, before: 't1', last: 'a1' });
});

test('compact の境界は要約つきの 1 項目にし、境界より前もページ送りで読める', async () => {
  const lines = [
    user('u1', null, 1),
    say('a1', 'u1', 2),
    { type: 'system', subtype: 'compact_boundary', uuid: 'b1', parentUuid: null, logicalParentUuid: 'a1', timestamp: at(3), content: 'Conversation compacted' },
    { ...user('c1', 'b1', 4, '要約'), isCompactSummary: true },
    user('u2', 'c1', 5),
    say('a2', 'u2', 6),
  ];
  const r = createTranscriptReader();
  const path = write(lines);
  const tail = await r.readHistory(path, { limit: 3 });
  assert.deepEqual(
    tail.items.map((i) => [i.seq, i.id, i.kind]),
    [
      [2, 'b1', 'compact'],
      [3, 'u2', 'user'],
      [4, 'msg_a2', 'assistant'],
    ],
  );
  assert.deepEqual(tail.items[0].parts, [{ type: 'text', text: '要約' }]);
  assert.equal(tail.hasMore, true);
  const older = await r.readHistory(path, { before: 2 });
  assert.deepEqual(ids(older), ['u1', 'msg_a1']);
  assert.equal(older.hasMore, false);
});

test('境界の無い compact の要約は、そのまま compact の項目として出る', async () => {
  const summary = { ...user('c1', 'a3', 8, '要約'), isCompactSummary: true };
  const { items } = await createTranscriptReader().readHistory(write([...LINES, summary]));
  assert.equal(items.at(-1)?.kind, 'compact');
});

test('読めない行は数え、裏の文脈と内部の system は出さず、知らない種類は unknown で残す', async () => {
  const extra = [
    { type: 'attachment', uuid: 'x1', parentUuid: 'a3', timestamp: at(7), attachment: { type: 'date' } },
    { type: 'system', subtype: 'stop_hook_summary', uuid: 'x2', parentUuid: 'x1', timestamp: at(8) },
    { type: 'novel-kind', uuid: 'x3', parentUuid: 'x2', timestamp: at(9) },
  ];
  const r = await createTranscriptReader().readHistory(write([...LINES, ...extra], '{壊れた行\n'));
  assert.equal(r.unreadable, 1);
  assert.deepEqual(
    r.items.map((i) => [i.id, i.kind]),
    [
      ['u1', 'user'],
      ['msg_1', 'assistant'],
      ['r1', 'tool'],
      ['msg_2', 'assistant'],
      ['x3', 'unknown'],
    ],
  );
});

test('追記は続きだけを読み、書きかけの最後の行は完成してから取り込む', async () => {
  const path = write(LINES.slice(0, 2));
  const r = createTranscriptReader();
  assert.deepEqual(ids(await r.readHistory(path)), ['u1', 'msg_1']);
  const before = r.stats.bytesRead;
  const next = JSON.stringify(user('u2', 'a1', 7, '続き'));
  appendFileSync(path, `${next.slice(0, 20)}`);
  assert.deepEqual(ids(await r.readHistory(path)), ['u1', 'msg_1']);
  appendFileSync(path, `${next.slice(20)}\n`);
  const after = await r.readHistory(path);
  assert.deepEqual(ids(after), ['u1', 'msg_1', 'u2']);
  assert.equal(after.unreadable, 0);
  assert.ok(r.stats.bytesRead - before < 3 * statSync(path).size);
});

test('末尾が改行の無い完結した行でも取り込む', async () => {
  const path = join(tmp(), 's.jsonl');
  writeFileSync(path, `${JSON.stringify(user('u1', null, 1))}\n${JSON.stringify(say('a1', 'u1', 2))}`);
  assert.deepEqual(ids(await createTranscriptReader().readHistory(path)), ['u1', 'msg_a1']);
});

test('ファイルが縮んだら作り直し、無ければ空', async () => {
  const path = write(LINES);
  const r = createTranscriptReader();
  assert.equal((await r.readHistory(path)).items.length, 4);
  writeFileSync(path, text([user('n1', null, 1)]));
  assert.deepEqual(ids(await r.readHistory(path)), ['n1']);
  assert.deepEqual(await r.readHistory(join(tmp(), 'none.jsonl')), { items: [], hasMore: false, unreadable: 0, total: 0 });
  assert.deepEqual(await r.readHistory(undefined), { items: [], hasMore: false, unreadable: 0, total: 0 });
});

test('既定の readHistory は末尾のページを返し、before で古い分を読む', async () => {
  const path = write(LINES);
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
});

const TURNS = 15000;
const bigLines = (): unknown[] => {
  const out: unknown[] = [];
  for (let i = 0; i < TURNS; i++) {
    out.push(user(`u${i}`, i === 0 ? null : `a${i - 1}`, 1, `質問 ${i} ${'あ'.repeat(40)}`));
    out.push(say(`a${i}`, `u${i}`, 2));
  }
  return out;
};

test('大きい会話ログでも、2 回目のページ送りと起動し直した後は全体を読まない', async () => {
  const dir = tmp();
  const path = write(bigLines());
  const size = statSync(path).size;

  const first = createTranscriptReader({ dir });
  const tail = await first.readHistory(path, { limit: 50 });
  assert.equal(tail.items.at(-1)?.seq, TURNS * 2 - 1);
  assert.ok(first.stats.bytesRead >= size);

  const mark = first.stats.bytesRead;
  const older = await first.readHistory(path, { before: tail.items[0].seq, limit: 50 });
  assert.equal(older.items.length, 50);
  assert.equal(older.items.at(-1)?.seq, tail.items[0].seq - 1);
  assert.ok(first.stats.bytesRead - mark < size / 50, `2 回目の読みが大きい: ${first.stats.bytesRead - mark}`);
  first.close();

  const second = createTranscriptReader({ dir });
  const again = await second.readHistory(path, { limit: 50 });
  assert.deepEqual(ids(again), ids(tail));
  assert.ok(second.stats.bytesRead < size / 50, `起動し直した後の読みが大きい: ${second.stats.bytesRead}`);

  appendFileSync(path, text([user('uN', `a${TURNS - 1}`, 9, '追記')]));
  const grown = await second.readHistory(path, { limit: 2 });
  assert.deepEqual(ids(grown), ['msg_a14999', 'uN']);
  assert.ok(second.stats.bytesRead < size / 50);
  second.close();
});

test('会話ログの形が読めないときだけ SDK の関数に頼り、1 回読んだ結果を持つ', async () => {
  const path = join(tmp(), 'abc-123.jsonl');
  writeFileSync(path, '{壊れた\n{これも\n');
  let calls = 0;
  const sdkMessages = async (id: string) => {
    calls++;
    assert.equal(id, 'abc-123');
    return [user('s0', null, 1, '一つめ'), say('s1', 's0', 2), user('s2', 's1', 3, '二つめ')];
  };
  const r = createTranscriptReader({ sdkMessages });
  const a = await r.readHistory(path, { limit: 2 });
  assert.deepEqual(ids(a), ['msg_s1', 's2']);
  assert.equal(a.hasMore, true);
  assert.deepEqual(ids(await r.readHistory(path, { before: 1 })), ['s0']);
  assert.equal(calls, 1);

  const ok = createTranscriptReader({ sdkMessages });
  await ok.readHistory(write(LINES));
  assert.equal(calls, 1);
});

test('会話ログの入口は頭だけを読む。無いファイルや入口の無いログは undefined', () => {
  assert.equal(transcriptEntrypoint(write([{ type: 'summary' }, { ...user('u1', null, 1), entrypoint: 'cli' }])), 'cli');
  assert.equal(transcriptEntrypoint(write([user('u1', null, 1)])), undefined);
  assert.equal(transcriptEntrypoint(join(tmp(), 'none.jsonl')), undefined);
  assert.equal(transcriptEntrypoint(undefined), undefined);
});

test('会話の一覧は SDK の listSessions を dir を付けずに呼ぶ（dir を付けると git を起動する）', async () => {
  const got: unknown[] = [];
  const list = (async (o?: unknown) => (got.push(o), [])) as Parameters<typeof listClaudeSessions>[1];
  await listClaudeSessions(50, list);
  await listClaudeSessions(undefined, list);
  assert.deepEqual(got, [{ limit: 50 }, {}]);
});
