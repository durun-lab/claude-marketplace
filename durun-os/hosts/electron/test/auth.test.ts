import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AuthSnapshot } from '@durun-os/sdk';
import type { AuthState } from '@durun-os/server/protocol';
import { createAuth } from '../src/main/auth.ts';
import { type Cipher, createSecrets } from '../src/main/secrets.ts';

/** safeStorage の代わり。平文がそのままファイルに載らないことを確かめるため、base64 に鍵を足して逆さにする。 */
const fakeCipher = (available = true): Cipher => ({
  available: () => available,
  encrypt: (plain) => Buffer.from([...Buffer.from(`k:${plain}`)].reverse()),
  decrypt: (data) => {
    const text = Buffer.from([...data].reverse()).toString();
    if (!text.startsWith('k:')) throw new Error('bad key');
    return text.slice(2);
  },
});

const withDir = async (fn: (dir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-auth-'));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const input = { origins: ['https://api.example.test'], value: 'sk-PLAIN-SECRET' };

test('秘密は暗号化して保存し、ファイルにも見出しにも平文を出さない', async () => {
  await withDir((dir) => {
    const s = createSecrets(dir, fakeCipher());
    s.set('example', input);
    const onDisk = readFileSync(join(dir, 'auth.json'), 'utf8');
    assert.ok(!onDisk.includes('sk-PLAIN-SECRET'));
    assert.ok(!JSON.stringify(s.snapshot()).includes('sk-PLAIN-SECRET'));
    assert.deepEqual(s.snapshot().secrets, [{ provider: 'example', origins: ['https://api.example.test'], header: 'Authorization' }]);
    // 開き直しても復号でき、サーバーへ渡す形にだけ値が入る。
    assert.equal(createSecrets(dir, fakeCipher()).state().secrets[0]?.value, 'sk-PLAIN-SECRET');
  });
});

test('鍵保管が使えないとき、送り先が https でないとき、値が空のときは保存しない', async () => {
  await withDir((dir) => {
    assert.throws(() => createSecrets(dir, fakeCipher(false)).set('example', input), /鍵保管/);
    const s = createSecrets(dir, fakeCipher());
    assert.throws(() => s.set('example', { ...input, origins: ['http://api.example.test'] }), /https/);
    assert.throws(() => s.set('example', { ...input, origins: [] }), /https/);
    assert.throws(() => s.set('example', { ...input, value: '' }), /値/);
    assert.throws(() => s.set('example', { ...input, header: 'bad header' }), /使えない/);
    assert.deepEqual(s.snapshot().secrets, []);
  });
});

test('鍵保管が変わって復号できない行は、仲介に渡さない', async () => {
  await withDir((dir) => {
    createSecrets(dir, fakeCipher()).set('example', input);
    const broken: Cipher = { ...fakeCipher(), decrypt: () => { throw new Error('keychain changed'); } };
    assert.deepEqual(createSecrets(dir, broken).state().secrets, []);
  });
});

test('秘密を消すと、その provider への許可も消える', async () => {
  await withDir((dir) => {
    const s = createSecrets(dir, fakeCipher());
    s.set('example', input);
    s.grant({ app: 'notes', provider: 'example', scope: 'read' });
    s.grant({ app: 'notes', provider: 'other', scope: 'read' });
    assert.equal(s.remove('example'), true);
    assert.deepEqual(s.snapshot().grants, [{ app: 'notes', provider: 'other', scope: 'read' }]);
  });
});

const setup = (dir: string, answer: boolean) => {
  const pushed: AuthState[] = [];
  const changes: AuthSnapshot[] = [];
  const asked: string[] = [];
  const secrets = createSecrets(dir, fakeCipher());
  const auth = createAuth({
    secrets,
    confirm: async (app, provider, scope) => (asked.push(`${app.id}:${provider}:${scope}`), answer),
    push: async (state) => void pushed.push(state),
    relay: async (body) => ({ status: 200, headers: {}, body: JSON.stringify(body) }),
    changed: (snap) => changes.push(snap),
  });
  return { auth, pushed, changes, asked };
};

const notes = { id: 'notes', title: 'メモ' };

test('許可を求めると人間に尋ね、許されたら記録してサーバーへ渡す', async () => {
  await withDir(async (dir) => {
    const { auth, pushed, changes, asked } = setup(dir, true);
    await auth.setSecret('example', input);
    assert.equal(await auth.request(notes, 'example', 'read'), true);
    assert.deepEqual(pushed.at(-1)?.grants, [{ app: 'notes', provider: 'example', scope: 'read' }]);
    assert.deepEqual(changes.at(-1)?.grants.length, 1);
    // 許可済みなら、もう尋ねない。
    assert.equal(await auth.request(notes, 'example', 'read'), true);
    assert.deepEqual(asked, ['notes:example:read']);
  });
});

test('人間が断ったら記録せず、アプリごと・スコープごとに別の許可になる', async () => {
  await withDir(async (dir) => {
    const refuse = setup(dir, false);
    await refuse.auth.setSecret('example', input);
    assert.equal(await refuse.auth.request(notes, 'example', 'read'), false);
    assert.deepEqual(refuse.auth.snapshot().grants, []);
    assert.ok(refuse.pushed.every((p) => p.grants.length === 0));
  });
  await withDir(async (dir) => {
    const { auth, asked } = setup(dir, true);
    await auth.setSecret('example', input);
    await auth.request(notes, 'example', 'read');
    await auth.request({ id: 'browser', title: 'ブラウザ' }, 'example', 'read');
    await auth.request(notes, 'example', 'write');
    assert.equal(asked.length, 3);
  });
});

test('未登録の provider は、尋ねずに理由つきで断る', async () => {
  await withDir(async (dir) => {
    const { auth, asked } = setup(dir, true);
    await assert.rejects(auth.request(notes, 'nothing', 'read'), /登録されていません/);
    assert.deepEqual(asked, []);
  });
});

test('許可を取り消すと、サーバーへ渡す許可からも消える', async () => {
  await withDir(async (dir) => {
    const { auth, pushed } = setup(dir, true);
    await auth.setSecret('example', input);
    await auth.request(notes, 'example', 'read');
    await auth.revoke({ app: 'notes', provider: 'example', scope: 'read' });
    assert.deepEqual(pushed.at(-1)?.grants, []);
  });
});

test('要求の中継には、画面が名乗ったアプリの id を載せる', async () => {
  await withDir(async (dir) => {
    const { auth } = setup(dir, true);
    const res = await auth.fetch('notes', 'example', 'read', { url: 'https://api.example.test/x' });
    assert.deepEqual(JSON.parse(res.body), { url: 'https://api.example.test/x', app: 'notes', provider: 'example', scope: 'read' });
  });
});
