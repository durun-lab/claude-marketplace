import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Inline } from '../src/markdown/inline.ts';
import { MAX_BODY, MAX_FILLED_CELLS, MAX_NODES } from '../src/markdown/limits.ts';
import { type Block, createMarkdownReader, parseMarkdown } from '../src/markdown/blocks.ts';

const text = (nodes: Inline[]): string => nodes.map((n) => ('text' in n ? n.text : 'children' in n ? text(n.children) : '⏎')).join('');

/** 塊を短い配列に直して比べる。箇条書きの項目は、中の塊の配列にする。 */
const brief = (b: Block): unknown => {
  switch (b.type) {
    case 'heading':
      return [`h${b.level}`, text(b.children)];
    case 'paragraph':
      return text(b.children);
    case 'code':
      return ['code', b.text];
    case 'quote':
      return ['quote', ...b.blocks.map(brief)];
    case 'list':
      return [b.ordered ? `ol${b.start}` : 'ul', ...b.items.map((i) => i.blocks.map(brief))];
    case 'table':
      return ['table', b.head.map(text), ...b.rows.map((r) => r.map(text))];
    case 'rule':
      return 'hr';
  }
};
const parsed = (body: string): Block[] => {
  const blocks = parseMarkdown(body);
  assert.ok(blocks, '整形の限りを超えていない');
  return blocks;
};
const read = (...lines: string[]): unknown[] => parsed(lines.join('\n')).map(brief);

test('見出し・段落・水平線を読む', () => {
  assert.deepEqual(read('# 題', '本文 1', '本文 2', '', '### 小見出し ###', '---', '* * *', '## C#', '#札', '####### 7'), [['h1', '題'], '本文 1⏎本文 2', ['h3', '小見出し'], 'hr', 'hr', ['h2', 'C#'], '#札⏎####### 7']);
  assert.deepEqual(read('', ' ', ''), []);
  assert.deepEqual(parsed('# a\r\nb\rc').map(brief), [['h1', 'a'], 'b⏎c']);
});

test('箇条書きを入れ子で読む', () => {
  assert.deepEqual(read('- a', '  - b', '    - c', '- d', '', '後の文'), [['ul', ['a', ['ul', ['b', ['ul', ['c']]]]], ['d']], '後の文']);
  assert.deepEqual(read('3. a', '4. b', '   続き'), [['ol3', ['a'], ['b⏎続き']]]);
  assert.deepEqual(read('\t- a', '- b').length, 2, '字下げが 4 桁なら、箇条書きではなくコード');
  assert.deepEqual(read('- a', '\t- b', '\t\t- c'), [['ul', ['a', ['ul', ['b', ['ul', ['c']]]]]]]);
});

test('番号の下を 2 つだけ下げた子も、入れ子として読む', () => {
  assert.deepEqual(read('1. a', '  - b', '    - c', '2. d'), [['ol1', ['a', ['ul', ['b', ['ul', ['c']]]]], ['d']]]);
});

test('項目の中に、段落・コード・表・引用を置ける', () => {
  assert.deepEqual(read('- a', '', '  段落', '', '  ```', '  x', '    y', '  ```', '  | h |', '  |---|', '  | 1 |', '', '  > 引用', '- b'), [
    ['ul', ['a', '段落', ['code', 'x\n  y'], ['table', ['h'], ['1']], ['quote', '引用']], ['b']],
  ]);
});

test('項目のあいだの空行と、作業の印を覚える', () => {
  const [tight] = parsed('- [x] a\n- [ ] b\n- [ ]');
  assert.ok(tight?.type === 'list' && !tight.loose);
  assert.deepEqual(tight.items.map((i) => i.checked), [true, false, undefined]);
  const [loose] = parsed('- a\n\n- b');
  assert.ok(loose?.type === 'list' && loose.loose && loose.items.length === 2);
});

test('段落の途中の、1 で始まらない番号は箇条書きにしない', () => {
  assert.deepEqual(read('公開は', '2026. 冬'), ['公開は⏎2026. 冬']);
  assert.deepEqual(read('手順:', '1. a'), ['手順:', ['ol1', ['a']]]);
});

test('コードは中の印を読まず、閉じなければ終わりまで出す', () => {
  assert.deepEqual(read('```ts', '# a', '', '<b>', '```', '後'), [['code', '# a\n\n<b>'], '後']);
  assert.deepEqual(read('~~~', '```', '~~~~'), [['code', '```']]);
  assert.deepEqual(read('```mermaid', 'graph TD'), [['code', 'graph TD']]);
  assert.deepEqual(read('    a', '', '      b', '', 'c'), [['code', 'a\n\n  b'], 'c']);
  assert.deepEqual(read('```', '\ta', '```'), [['code', '\ta']]);
});

test('引用は入れ子で読む', () => {
  assert.deepEqual(read('> # a', '> - b', '>> c', '後'), [['quote', ['h1', 'a'], ['ul', ['b']], ['quote', 'c']], '後']);
});

test('表の列の寄せと、足りないセル・多いセルを読む', () => {
  const [t] = parsed('| 名 | 数 | 注 |\n|:--|--:|:-:|\n| a \\| b | 1 |\n| c | 2 | d | e |\n後の文');
  assert.ok(t?.type === 'table');
  assert.deepEqual(t.align, ['left', 'right', 'center']);
  assert.deepEqual(brief(t), ['table', ['名', '数', '注'], ['a | b', '1', ''], ['c', '2', 'd | e']]);
  assert.deepEqual(read('前の文', 'a | b', '--- | ---', '1 | 2', '後の文'), ['前の文', ['table', ['a', 'b'], ['1', '2']], '後の文']);
});

test('列の数が揃わない表は、文字のまま段落で出す', () => {
  assert.deepEqual(read('| a | b |', '|---|', '| 1 | 2 |'), ['| a | b |⏎|---|⏎| 1 | 2 |']);
});

test('HTML とスクリプトは、段落の文字になる', () => {
  assert.deepEqual(read('<script>', 'alert(1)', '</script>', '', '<details><summary>a</summary>', '', '**b**'), ['<script>⏎alert(1)⏎</script>', '<details><summary>a</summary>', 'b']);
});

test('深い入れ子でも、文字を落とさずに読み終える', () => {
  const depth = 5000;
  assert.match(JSON.stringify(parsed(`${'>'.repeat(depth)}底`)), /底/);
  assert.match(JSON.stringify(parsed(Array.from({ length: 200 }, (_, i) => `${'  '.repeat(i)}- ${i === 199 ? '底' : i}`).join('\n'))), /底/);
});

test('足りないセルを埋める数が限りを超える表は、文字のまま出す', () => {
  const table = (columns: number, rows: number): string => ['|a'.repeat(columns), '|-'.repeat(columns), ...Array.from({ length: rows }, () => '|')].join('\n');
  const [small] = parsed(table(100, 50));
  assert.equal(small?.type === 'table' && small.rows.length, 50);
  const wide = table(1000, 1000);
  assert.ok(wide.length < 7000);
  assert.deepEqual(parsed(`${wide}\n\n後の文`).map((b) => b.type), ['paragraph', 'paragraph']);
  assert.ok(brief(parsed(wide)[0] as Block) === wide, '文字を落とさない');
  // 引用の中に小さな表を並べても、全部で数えて止める。
  const each = Math.floor(MAX_FILLED_CELLS / 100) - 1;
  const quoted = Array.from({ length: Math.ceil(MAX_NODES / MAX_FILLED_CELLS) + 2 }, () => table(100, each)).join('\n\n').replaceAll(/^/gm, '> ');
  assert.equal(parseMarkdown(quoted), undefined);
});

test('長すぎる本文と、要素が多すぎる本文は整形しない', () => {
  assert.equal(parseMarkdown('あ'.repeat(MAX_BODY + 1)), undefined);
  assert.ok(parseMarkdown('あ'.repeat(MAX_BODY)));
  assert.equal(parseMarkdown('- a\n'.repeat(MAX_NODES / 2)), undefined);
});

/** 種から決まる疑似乱数（線形合同法）。同じ種なら同じ本文になる。 */
const random = (seed: number) => {
  let s = seed;
  return (n: number): number => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return Math.floor((s / 2147483648) * n);
  };
};

test('書き足しながら読んでも、どの時点でも、全体を読み直したときと同じになる', () => {
  const parts = ['文', '# 見出し', '#', 'a | b', '|a|b|', '|-|-|', '|x|', '-', '- 項目', '  - 子', '1. 番', '    字下げ', '```', '~~~', '> 引用', '---', '**太', '字**', ' ', '|', '\n', '\n', '\n', '\n\n', '\r\n', '\r'];
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed);
    const live = createMarkdownReader();
    const plain = createMarkdownReader();
    let body = '';
    for (let i = 0; i < 40; i++) {
      body += parts[next(parts.length)];
      assert.deepEqual(plain(body), parseMarkdown(body), JSON.stringify(body));
      assert.deepEqual(live(body, true), createMarkdownReader()(body, true), JSON.stringify(body));
    }
    assert.deepEqual(live(body), parseMarkdown(body), '書き終えたら、書き途中の読み方を残さない');
  }
});

test('書き足しても、書き終えた塊は同じ物を返す。書き直されたら始めから読む', () => {
  const read = createMarkdownReader();
  const before = read('# 見出し\n\n段落\n\n- a\n- b\n\n終わりの段', true);
  const after = read('# 見出し\n\n段落\n\n- a\n- b\n\n終わりの段落\n続き', true);
  assert.deepEqual(after?.map((b, i) => b === before?.[i]), [true, true, false, false], '次の塊を読み終えるまでは、確かめ直す');
  assert.deepEqual(read('別の本文')?.map(brief), ['別の本文']);
});

test('書き途中の囲みはコード、書き途中の区切りは表として出す', () => {
  const live = (body: string): unknown[] => (createMarkdownReader()(body, true) ?? []).map(brief);
  assert.deepEqual(live('文\n\n```ts\nconst a = 1;\n**b'), ['文', ['code', 'const a = 1;\n**b']]);
  for (const under of ['|', '|-', '|---|', '| --- | :-']) {
    assert.deepEqual(live(`文\n| a | b |\n${under}`), ['文', ['table', ['a', 'b']]], under);
    assert.deepEqual(live(`> | a | b |\n> ${under}`), [['quote', ['table', ['a', 'b']]]], under);
  }
  assert.deepEqual(live('| a | b |\n|\n\n後の文'), ['| a | b |⏎|', '後の文'], '書き終えた行には当てない');
});

test('書き足す間も、整形の限りを全体の合計で数える', () => {
  const read = createMarkdownReader();
  const line = `${'- a\n'.repeat(10)}\n文\n\n`;
  let body = '';
  while (read(body, true) && body.length < MAX_BODY) body += line.repeat(20);
  assert.equal(parseMarkdown(body), undefined);
  assert.ok(parseMarkdown(body.slice(0, -line.length * 20)), '全体を読んだときと同じ所で止まる');
});
