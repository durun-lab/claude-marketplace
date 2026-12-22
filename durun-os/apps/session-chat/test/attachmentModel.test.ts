import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentLabel, sizeOf, toAttachment, TOTAL_MAX } from '../src/attachmentModel.ts';

const MB = 1024 * 1024;
const file = (name: string, type: string, body: Uint8Array | string, size?: number) => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return { name, type, size: size ?? bytes.length, arrayBuffer: async () => new Uint8Array(bytes).buffer };
};
const no = async (...args: Parameters<typeof toAttachment>): Promise<string> => {
  const r = await toAttachment(...args);
  return 'no' in r ? r.no : '';
};

test('画像と PDF は種類のまま、ほかは中身が UTF-8 の文字なら text/plain で添える', async () => {
  assert.deepEqual(await toAttachment(file('a.png', 'image/png', new Uint8Array([137, 80])), 0), { name: 'a.png', mediaType: 'image/png', data: 'iVA=' });
  assert.deepEqual(await toAttachment(file('a.ts', 'video/mp2t', 'あ'), 0), { name: 'a.ts', mediaType: 'text/plain', data: Buffer.from('あ').toString('base64') });
});

test('読めない種類、空、大きすぎるものは、名前つきの理由で断る', async () => {
  assert.match(await no(file('a.bmp', 'image/bmp', new Uint8Array([66, 77, 255, 0])), 0), /^a\.bmp は添付できません/);
  assert.match(await no(file('空', '', ''), 0), /空のファイル/);
  assert.match(await no(file('a.png', 'image/png', '', 8 * MB), 0), /7\.5MB まで/);
  assert.match(await no(file('log.txt', 'text/plain', 'x'.repeat(300 * 1024)), 0), /256KB まで/);
  assert.match(await no(file('b.pdf', 'application/pdf', 'x'), TOTAL_MAX), /合計が 20MB/);
});

test('base64 の長さから中身の大きさを出し、大きな中身も途切れずに写す', async () => {
  for (const n of [1, 2, 3, 100_000]) {
    const a = await toAttachment(file('a.png', 'image/png', new Uint8Array(n).fill(7)), 0);
    assert.ok('data' in a);
    assert.equal(sizeOf(a), n);
    assert.equal(Buffer.from(a.data, 'base64').length, n);
  }
});

test('名前の無い画像は「画像」と呼ぶ', () => {
  assert.equal(attachmentLabel({ mediaType: 'image/png' }), '画像');
  assert.equal(attachmentLabel({ mediaType: 'text/plain', name: 'a.ts' }), 'a.ts');
});
