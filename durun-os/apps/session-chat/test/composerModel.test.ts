import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptCommand, matchCommands, moveActive, slashWord } from '../src/composerModel.ts';

const cmd = (name: string, aliases?: string[]) => ({ name, description: '', ...(aliases ? { aliases } : {}) });

test('補完の語は、文頭の / からカーソルまでが 1 語のときだけ取る', () => {
  assert.equal(slashWord('/', 1), '');
  assert.equal(slashWord('/comp', 5), 'comp');
  assert.equal(slashWord('/compact 短く', 3), 'co');
  assert.equal(slashWord('/compact ', 9), undefined);
  assert.equal(slashWord('src/a', 5), undefined);
  assert.equal(slashWord('見て\n/co', 6), undefined);
  assert.equal(slashWord('/co', 0), undefined);
});

test('候補は、頭からの一致、プラグイン名の後ろの一致、途中の一致の順に並べ、別名でも当てる', () => {
  const all = [cmd('recompile'), cmd('tools:compare'), cmd('compact'), cmd('usage', ['cost'])];
  assert.deepEqual(matchCommands(all, 'comp').map((c) => c.name), ['compact', 'tools:compare', 'recompile']);
  assert.deepEqual(matchCommands(all, 'COST').map((c) => c.name), ['usage']);
  assert.deepEqual(matchCommands(all, '').length, 4);
  assert.deepEqual(matchCommands(all, 'zzz'), []);
});

test('選んだコマンドで打ちかけの語を置き換え、後ろの文は残す', () => {
  assert.deepEqual(acceptCommand('/co', 'compact'), { text: '/compact ', caret: 9 });
  assert.deepEqual(acceptCommand('/co 短く', 'compact'), { text: '/compact 短く', caret: 9 });
});

test('上下の選択は端で回る', () => {
  assert.equal(moveActive(0, -1, 3), 2);
  assert.equal(moveActive(2, 1, 3), 0);
});
