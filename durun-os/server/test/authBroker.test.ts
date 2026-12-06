import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrokerError, createBroker, parseAuthState } from '../src/authBroker.ts';
import { type AuthFetchBody, type AuthState, normalizeOrigin } from '../src/protocol.ts';

const state: AuthState = {
  secrets: [{ provider: 'github', origins: ['https://api.github.com'], header: 'Authorization', prefix: 'Bearer ', value: 'ghp_SECRET' }],
  grants: [{ app: 'notes', provider: 'github', scope: 'read' }],
};

type Seen = { url: string; headers: Headers; redirect: unknown };
const brokerWith = (reply: () => Response = () => new Response('ok', { status: 200, headers: { 'x-a': 'b' } })) => {
  const seen: Seen[] = [];
  const fakeFetch = (async (url: URL, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Headers, redirect: init.redirect });
    return reply();
  }) as unknown as typeof fetch;
  const broker = createBroker({ fetch: fakeFetch });
  broker.setState(state);
  return { broker, seen };
};

const req = (over: Partial<AuthFetchBody> = {}): AuthFetchBody => ({ app: 'notes', provider: 'github', scope: 'read', url: 'https://api.github.com/user', ...over });
const status = async (p: Promise<unknown>): Promise<number | undefined> => p.then(() => undefined, (e: BrokerError) => e.status);

test('許可済みのアプリの要求に、秘密をヘッダーとして付けて送る', async () => {
  const { broker, seen } = brokerWith();
  const res = await broker.fetch(req());
  assert.equal(res.status, 200);
  assert.equal(res.body, 'ok');
  assert.equal(seen[0]?.headers.get('authorization'), 'Bearer ghp_SECRET');
  assert.equal(seen[0]?.redirect, 'manual');
  assert.ok(!JSON.stringify(res).includes('ghp_SECRET'));
});

test('アプリが渡した同名のヘッダーは、秘密で上書きする', async () => {
  const { broker, seen } = brokerWith();
  await broker.fetch(req({ headers: { authorization: 'Bearer mine', Accept: 'text/plain', host: 'evil.test' } }));
  assert.equal(seen[0]?.headers.get('authorization'), 'Bearer ghp_SECRET');
  assert.equal(seen[0]?.headers.get('accept'), 'text/plain');
  assert.equal(seen[0]?.headers.get('host'), null);
});

test('許可の無いアプリ・プロバイダ・スコープは断る', async () => {
  const { broker, seen } = brokerWith();
  assert.equal(await status(broker.fetch(req({ app: 'browser' }))), 403);
  assert.equal(await status(broker.fetch(req({ scope: 'write' }))), 403);
  assert.equal(await status(broker.fetch(req({ provider: 'slack' }))), 404);
  assert.equal(seen.length, 0);
});

test('登録した送り先と違うオリジンには、秘密を付けて送らない', async () => {
  const { broker, seen } = brokerWith();
  for (const url of ['https://evil.test/user', 'http://api.github.com/user', 'https://api.github.com.evil.test/', 'https://api.github.com:8443/', 'not a url']) {
    assert.ok([400, 403].includes((await status(broker.fetch(req({ url })))) ?? 0), url);
  }
  assert.equal(seen.length, 0);
});

test('リダイレクトはそのまま返し、辿らない', async () => {
  const { broker } = brokerWith(() => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }));
  const res = await broker.fetch(req());
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, 'https://evil.test/');
});

test('送信の失敗は 502 として理由を返す', async () => {
  const broker = createBroker({ fetch: (async () => Promise.reject(new Error('boom'))) as unknown as typeof fetch });
  broker.setState(state);
  assert.equal(await status(broker.fetch(req())), 502);
});

test('clear すると秘密も許可も消える', async () => {
  const { broker } = brokerWith();
  broker.clear();
  assert.equal(await status(broker.fetch(req())), 404);
});

test('メインから届いた本文は、形の合わない行と https 以外の送り先を捨てる', () => {
  const parsed = parseAuthState({
    secrets: [
      { provider: 'a', origins: ['https://a.test', 'http://a.test', 'https://a.test/path'], header: 'X-Key', prefix: '', value: 'v' },
      { provider: 'b', origins: ['http://b.test'], header: 'X-Key', prefix: '', value: 'v' },
      { provider: 'c', origins: ['https://c.test'], header: 'bad header', prefix: '', value: 'v' },
      { provider: 'd', origins: ['https://d.test'], header: 'X-Key', prefix: '', value: 'v\r\nx: y' },
    ],
    grants: [{ app: 'x', provider: 'a', scope: 's' }, { app: 'x' }],
  });
  assert.deepEqual(parsed.secrets.map((s) => [s.provider, s.origins]), [['a', ['https://a.test']]]);
  assert.equal(parsed.grants.length, 1);
  assert.equal(normalizeOrigin('https://a.test/'), 'https://a.test');
});
