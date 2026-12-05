// セッション（エージェント）が、アプリのブラウザペインを CDP 経由で操作する実演。
// 使い方: アプリを起動してから `pnpm agent-demo [URL]`
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'https://example.com';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
const pages = browser.contexts().flatMap((c) => c.pages());
console.log('pages:', pages.map((p) => p.url()));

// アプリ自身の UI（file://）と子ウィンドウ以外が、ブラウザペインのページ。
const ui = pages.find((p) => p.url().startsWith('file://') && !p.url().includes('overlay'));
const pane = pages.filter((p) => !p.url().startsWith('file://') && !p.url().startsWith('devtools://')).at(0);
if (!pane) {
  console.error('ブラウザペインのページが見つかりません');
  process.exit(1);
}

const busy = (v) => ui?.evaluate((b) => window.mock.agentBusy(b), v);
try {
  await busy(true);
  console.log('操作するペイン:', await pane.title(), pane.url());
  await pane.goto(url, { waitUntil: 'domcontentloaded' });
  await pane.waitForTimeout(1500);
  console.log('開いた URL:', pane.url());
  console.log('タイトル:', await pane.title());
  const text = await pane.evaluate(() => document.body.innerText);
  console.log('本文(先頭300字):\n' + text.slice(0, 300));
} finally {
  await busy(false);
  await browser.close();
}
