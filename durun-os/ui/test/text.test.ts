import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visibleText } from '../src/text.ts';

test('改行として読まれる文字を、どれも改行にする', () => {
  assert.equal(visibleText('a\rb\r\nc\u2028d\u2029e\nf'), 'a\nb\nc\nd\ne\nf');
});

test('制御文字、双方向の制御文字、幅の無い文字を見える形に替える', () => {
  assert.equal(visibleText('rm \u202Etxt.\u2066a\u2069'), 'rm \\u202Etxt.\\u2066a\\u2069');
  assert.equal(visibleText('a\u200Bb\uFEFFc\u00ADd\u3164e\0f\x1B[2Kg\x85h'), 'a\\u200Bb\\uFEFFc\\u00ADd\\u3164e\\u0000f\\u001B[2Kg\\u0085h');
  assert.equal(visibleText('x\u{E0041}'), 'x\\u{E0041}');
});

test('普通の文、タブ、絵文字はそのまま残す', () => {
  for (const s of ['日本語\t英語 a-b_c', '⚠️ 注意', '👨‍👩‍👧 と 👩🏽‍💻', '❤️‍🔥']) assert.equal(visibleText(s), s);
  assert.equal(visibleText('a\u200Db 1\uFE0F'), 'a\\u200Db 1\\uFE0F', '絵文字につながらなければ替える');
});
