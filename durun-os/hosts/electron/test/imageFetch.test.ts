import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fetchImage } from '../src/main/imageFetch.ts';

const reply = (body: string, type: string, url = 'https://example.com/a.png'): typeof fetch =>
  (async () => Object.defineProperty(new Response(body, { headers: { 'content-type': type } }), 'url', { value: url })) as typeof fetch;

test('https の画像は、種類と大きさが合えば取れる', async () => {
  const got = await fetchImage('https://example.com/a.png', 100, reply('png', 'image/png'));
  assert.equal(got?.type, 'image/png');
  assert.equal(Buffer.from(got?.bytes ?? []).toString(), 'png');
});

test('画像でない種類、上限を超える大きさ、https でない転送先は弾く', async () => {
  assert.equal(await fetchImage('https://example.com/a', 100, reply('<svg/>', 'image/svg+xml')), undefined);
  assert.equal(await fetchImage('https://example.com/a', 2, reply('png', 'image/png')), undefined);
  assert.equal(await fetchImage('https://example.com/a', 100, reply('png', 'image/png', 'http://example.com/a.png')), undefined);
});

test('https でない URL は、ローカルの偽のサーバーへ繋がずに弾く', async () => {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.writeHead(200, { 'content-type': 'image/png' }).end('png');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address() as { port: number };
    assert.equal(await fetchImage(`http://127.0.0.1:${port}/a.png`, 100), undefined);
    assert.equal(await fetchImage('file:///etc/passwd', 100), undefined);
    assert.equal(hits, 0);
  } finally {
    server.close();
  }
});
