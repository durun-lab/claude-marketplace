import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUS_PATHS, type BusMessage } from '@durun-os/server/protocol';
import { linkBus } from '../src/main/busLink.ts';

const turn = (): Promise<void> => new Promise((r) => setImmediate(r));
const TURNS_MAX = 1000;
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < TURNS_MAX && !ok(); i++) await turn();
  assert.ok(ok(), '待っていることが起きない');
};

test('切れている間に全量を読んでも、つなぎ直しでは前の受け手へ渡した版からの続きを求める', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-buslink-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'token'), 't');
  const streams: { since: string | null; send: (m: BusMessage) => void; close: () => void }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.pathname.startsWith(BUS_PATHS.resource)) return Response.json({ rev: 5, value: 'v5' });
    if (url.pathname !== BUS_PATHS.stream) return new Response('{}');
    const body = new ReadableStream<Uint8Array>({
      start: (c) => void streams.push({ since: url.searchParams.get('since'), send: (m) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(m)}\n\n`)), close: () => c.close() }),
    });
    return new Response(body);
  });
  const got: BusMessage[] = [];
  const link = linkBus({ base: 'http://bus.test', tokenFile: join(dir, 'token'), onMessage: (m) => got.push(m) });

  await until(() => streams.length === 1);
  streams[0]?.send({ kind: 'hello', epoch: 'a' });
  streams[0]?.send({ kind: 'delta', resource: 'r', from: 0, to: 1, patch: 'p1' });
  await until(() => got.length === 2);
  streams[0]?.close();
  for (let i = 0; i < 20; i++) await turn();
  assert.equal((await link.read('r'))?.rev, 5);
  assert.equal((await link.read('first'))?.rev, 5);
  t.mock.timers.tick(60_000);
  await until(() => streams.length === 2);
  assert.deepEqual(JSON.parse(streams[1]?.since ?? ''), { epoch: 'a', revs: { r: 1, first: 5 } });
});
