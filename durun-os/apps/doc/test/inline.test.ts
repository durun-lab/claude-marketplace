import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Inline, parseInline, safeUrl } from '../src/inline.ts';
import { MAX_NEST } from '../src/limits.ts';

/** 木を短い印に直して比べる。リンクは <a URL>文</a>。 */
const show = (nodes: Inline[]): string =>
  nodes
    .map((n) => {
      if (n.type === 'text') return n.text;
      if (n.type === 'br') return '⏎';
      if (n.type === 'code') return `<code>${n.text}</code>`;
      if (n.type === 'link') return `<a ${n.href}>${show(n.children)}</a>`;
      return `<${n.type}>${show(n.children)}</${n.type}>`;
    })
    .join('');
const same = (cases: readonly (readonly [string, string])[]): void => {
  for (const [text, want] of cases) assert.equal(show(parseInline(text)), want, text);
};

test('強調は入れ子で読み、閉じない印は文字のまま残す', () => {
  same([
    ['**太字**と*斜体*と~~取り消し~~', '<strong>太字</strong>と<em>斜体</em>と<del>取り消し</del>'],
    ['***両方***', '<em><strong>両方</strong></em>'],
    ['**太字の*斜体*も**', '<strong>太字の<em>斜体</em>も</strong>'],
    ['これは**「重要」**です', 'これは<strong>「重要」</strong>です'],
    ['**閉じない', '**閉じない'],
    ['2 * 3 * 4', '2 * 3 * 4'],
    ['snake_case_name と _斜体_', 'snake_case_name と <em>斜体</em>'],
    ['**数の合わない* 印', '*<em>数の合わない</em> 印'],
    ['~/bin と ~/dev', '~/bin と ~/dev'],
  ]);
});

test('コードの中では、ほかの印を読まない', () => {
  same([
    ['`**a**` と ``a`b``', '<code>**a**</code> と <code>a`b</code>'],
    ['`閉じない **太字**', '`閉じない <strong>太字</strong>'],
    ['\\*a\\* \\`b\\`', '*a* `b`'],
    ['C:\\Users\\me', 'C:\\Users\\me'],
  ]);
});

test('改行はそのまま描く', () => same([['a\nb\\\nc', 'a⏎b⏎c']]));

test('リンクと裸の URL を読む', () => {
  same([
    ['[**例**](https://example.com/a_(b) "題")', '<a https://example.com/a_(b)><strong>例</strong></a>'],
    ['詳しくはhttps://example.com/a?b=1を見る。', '詳しくは<a https://example.com/a?b=1>https://example.com/a?b=1</a>を見る。'],
    ['(https://example.com/x). ', '(<a https://example.com/x>https://example.com/x</a>). '],
    ['**https://example.com/x**', '<strong><a https://example.com/x>https://example.com/x</a></strong>'],
    ['<https://example.com/>', '<a https://example.com/>https://example.com/</a>'],
    ['[a](', '[a]('],
    ['[a][b] と [c]', '[a][b] と [c]'],
  ]);
});

test('画像は読み込まず、リンクにする', () => {
  same([
    ['![図](https://example.com/a.png)', '<a https://example.com/a.png>図</a>'],
    ['[![状態](https://example.com/b.svg)](https://example.com/ci)', '<a https://example.com/ci>状態</a>'],
    ['![図](data:image/png;base64,AA)', '![図](data:image/png;base64,AA)'],
  ]);
});

test('http と https のほかの URL は、書いてあるとおりの文字で出す', () => {
  for (const text of [
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](<java\tscript:alert(1)>)',
    '[x](&#106;avascript:alert(1))',
    '[x](data:text/html,<script>alert(1)</script>)',
    '[x](file:///C:/Windows/win.ini)',
    '[x](vbscript:a)',
    '[x](//example.com)',
    '[x](docs/a.md)',
    '[x](https://)',
    '<javascript:alert(1)>',
  ]) {
    same([[text, text]]);
  }
  assert.equal(safeUrl(' https://example.com'), undefined);
  assert.equal(safeUrl('HTTPS://EXAMPLE.com'), 'https://example.com/');
});

test('HTML は文字のまま残す', () => {
  for (const text of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<b>太字</b><br>', '&lt;b&gt;']) same([[text, text]]);
});

/** 木の深さ。同じ形が並ぶので、先頭の分だけを見る。 */
const depth = (list: Inline[]): number => Math.max(0, ...[...new Set(list)].slice(0, 100).map((n) => ('children' in n ? 1 + depth(n.children) : 0)));

test('1 組の長い印からも、限りより深い木を作らず、余った印は文字に戻す', () => {
  for (const s of ['*'.repeat(1000), '_'.repeat(1001)]) {
    const nodes = parseInline(`${s}a${s}`);
    assert.equal(depth(nodes), MAX_NEST);
    assert.match(show(nodes).replace(/<[^>]+>/g, ''), /^([*_])\1+a\1+$/);
  }
  // 外の印の中にさらに長い印があっても、合わせて数える。
  const nested = parseInline(Array.from({ length: 15 }, (_, i) => (i % 2 ? '__' : '**').repeat(5)).join('x ') + 'a' + '**__'.repeat(100));
  assert.ok(depth(nested) <= MAX_NEST);
});

test('印だけが並ぶ長い本文でも、木を深くせずに読み終える', () => {
  const size = 20_000;
  for (const s of ['[', '![', '*a ', '**a _b ', '`a``', '<', 'http://%', '[a](']) {
    const nodes = parseInline(s.repeat(size));
    assert.ok(depth(nodes) < 50, s);
  }
});

test('URL に見えるリンクの文が行き先と違えば、行き先のホストを添える', () => {
  const host = (text: string): string | undefined => parseInline(text).flatMap((n) => (n.type === 'link' ? [n.host ?? '同じ'] : []))[0];
  for (const label of ['https://github.com/a', '**github.com**', '`github.com/a`', 'HTTPS://github.com:8443', 'https://github.com を見る', 'http://']) assert.equal(host(`[${label}](https://evil.example/x)`), 'evil.example', label);
  assert.equal(host('[github.com](https://github.com@evil.example/)'), 'evil.example');
  for (const same of ['[https://github.com/a](https://github.com/b)', '[GitHub.com](https://github.com/)', '[例え.jp](https://例え.jp/)', '[PR 466](https://github.com/x)', '[変更した。確認する](https://github.com/x)', 'https://github.com/x', '<https://github.com/x>']) assert.equal(host(same), '同じ', same);
});

test('リンクの文の制御文字は、見える形で出す', () => {
  same([['[git\u202Ehub\u200B](https://example.com/)', '<a https://example.com/>git\\u202Ehub\\u200B</a>']]);
});
