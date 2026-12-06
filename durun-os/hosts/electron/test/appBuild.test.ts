// アプリごとの ESM のビルド。preact と sdk は import map の 1 つのコピーを指し、ビルドには含めない。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { appEntries, buildApp, buildVendor } from '../appBuild.ts';
import { devIndexHtml, importMapJson, VENDOR } from '../src/main/devAssets.ts';

const dist = mkdtempSync(join(tmpdir(), 'durun-os-appbuild-'));
after(() => rmSync(dist, { recursive: true, force: true }));

test('アプリの入口は apps/*/package.json の exports から決まる', () => {
  const ids = appEntries().map((a) => a.id);
  assert.ok(ids.includes('notes') && ids.includes('session-chat'));
});

test('アプリの ESM は preact と sdk を import のまま残し、自分の CSS を別に出す', async () => {
  const notes = appEntries().find((a) => a.id === 'notes');
  assert.ok(notes);
  await buildApp(dist, 'notes', notes.entry);
  const js = readFileSync(join(dist, 'apps/notes/index.js'), 'utf8');
  assert.match(js, /from "preact"/);
  assert.match(js, /from "preact\/hooks"/);
  assert.match(js, /from "preact\/jsx-runtime"/);
  assert.match(js, /from "@durun-os\/sdk"/);
  assert.ok(js.length < 60_000, 'preact や sdk を抱え込んでいない');
  const built = JSON.parse(readFileSync(join(dist, 'apps/notes/built.json'), 'utf8')) as { id: string; version: string; css: boolean };
  assert.deepEqual([built.id, built.css], ['notes', true]);
  assert.ok(existsSync(join(dist, 'apps/notes/index.css')));
});

test('vendor は preact の 3 本と sdk を 1 つずつ作り、hooks と jsx-runtime は preact を import で指す', async () => {
  await buildVendor(dist);
  for (const file of Object.values(VENDOR)) assert.ok(existsSync(join(dist, file)), file);
  for (const file of [VENDOR['preact/hooks'], VENDOR['preact/jsx-runtime'], VENDOR['@durun-os/sdk']]) assert.match(readFileSync(join(dist, file), 'utf8'), /from "preact"/, file);
  assert.ok(!existsSync(join(dist, 'vendor/sdk.css')), 'sdk の CSS は画面が別に読む');
});

test('index.html に import map を差し込み、CSP はそのハッシュだけを許す', () => {
  const html = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src data:">\n<link rel="stylesheet" href="renderer.css">';
  const out = devIndexHtml(html);
  assert.ok(out.includes(`<script type="importmap">${importMapJson()}</script>`));
  assert.match(out, /default-src 'self'; script-src 'self' 'sha256-[A-Za-z0-9+/=]+';/);
  assert.ok(out.indexOf('importmap') < out.indexOf('stylesheet'));
});
