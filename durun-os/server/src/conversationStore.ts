// 会話の表と id の列（segments）。Node の組み込みの node:sqlite に置き、書くたびに確定させる（終了のシグナルを当てにしない）。
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type ConversationRow = { id: string; claudeSessionId: string; cwd: string; title: string; createdAt: number; updatedAt: number; labels: Record<string, string> };
export type SegmentRow = { conversation: string; claudeSessionId: string; transcriptPath?: string; startedBy: string; startedAt: number; endedBy?: string };

/** 会話ログに今書いているプロセス。行が無ければ書き手は none。 */
export type WriterRow = { conversation: string; kind: 'sdk' | 'terminal'; pid?: number; startedAt: number; terminal?: string };

export type DeliveryState ='queued' | 'held' | 'writing' | 'accepted' | 'recorded' | 'failed';
export type DeliveryRow = { clientId: string; uuid: string; conversation: string; text: string; sender: { kind: string; id?: string }; state: DeliveryState; reason?: string; createdAt: number };
/** 終わった状態。これ以外は起こし直しの突き合わせの対象。 */
export const SETTLED: readonly DeliveryState[] = ['recorded', 'failed'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, claude_session_id TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, labels TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS segments (
  conversation TEXT NOT NULL, claude_session_id TEXT NOT NULL, transcript_path TEXT,
  started_by TEXT NOT NULL, started_at INTEGER NOT NULL, ended_by TEXT,
  PRIMARY KEY (conversation, claude_session_id)
);
CREATE TABLE IF NOT EXISTS deliveries (
  client_id TEXT PRIMARY KEY, uuid TEXT NOT NULL, conversation TEXT NOT NULL, text TEXT NOT NULL, sender TEXT NOT NULL,
  state TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS writers (
  conversation TEXT PRIMARY KEY, kind TEXT NOT NULL, pid INTEGER, started_at INTEGER NOT NULL, terminal TEXT
);`;

type Raw = Record<string, string | number | null>;

const rowOf = (r: Raw): ConversationRow => ({
  id: String(r.id),
  claudeSessionId: String(r.claude_session_id),
  cwd: String(r.cwd),
  title: String(r.title),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  labels: JSON.parse(String(r.labels)) as Record<string, string>,
});

const segmentOf = (r: Raw): SegmentRow => ({
  conversation: String(r.conversation),
  claudeSessionId: String(r.claude_session_id),
  ...(r.transcript_path === null ? {} : { transcriptPath: String(r.transcript_path) }),
  startedBy: String(r.started_by),
  startedAt: Number(r.started_at),
  ...(r.ended_by === null ? {} : { endedBy: String(r.ended_by) }),
});

const writerOf = (r: Raw): WriterRow => ({
  conversation: String(r.conversation),
  kind: String(r.kind) === 'terminal' ? 'terminal' : 'sdk',
  ...(r.pid === null ? {} : { pid: Number(r.pid) }),
  startedAt: Number(r.started_at),
  ...(r.terminal === null ? {} : { terminal: String(r.terminal) }),
});

const deliveryOf = (r: Raw): DeliveryRow => ({
  clientId: String(r.client_id),
  uuid: String(r.uuid),
  conversation: String(r.conversation),
  text: String(r.text),
  sender: JSON.parse(String(r.sender)) as DeliveryRow['sender'],
  state: String(r.state) as DeliveryState,
  ...(r.reason === null ? {} : { reason: String(r.reason) }),
  createdAt: Number(r.created_at),
});

/** path に ':memory:' を渡すと、ファイルを作らない（テスト用）。 */
export const createConversationStore = (path: string) => {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return {
    all: (): ConversationRow[] => (db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC').all() as Raw[]).map(rowOf),
    get: (id: string): ConversationRow | undefined => {
      const r = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Raw | undefined;
      return r && rowOf(r);
    },
    insert: (c: ConversationRow): void => {
      db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?)').run(c.id, c.claudeSessionId, c.cwd, c.title, c.createdAt, c.updatedAt, JSON.stringify(c.labels));
    },
    touch: (id: string, patch: { title?: string; updatedAt: number }): void => {
      db.prepare('UPDATE conversations SET title = COALESCE(?, title), updated_at = ? WHERE id = ?').run(patch.title ?? null, patch.updatedAt, id);
    },
    addSegment: (s: SegmentRow): void => {
      db.prepare('INSERT OR IGNORE INTO segments VALUES (?, ?, ?, ?, ?, ?)').run(s.conversation, s.claudeSessionId, s.transcriptPath ?? null, s.startedBy, s.startedAt, s.endedBy ?? null);
    },
    segments: (conversation: string): SegmentRow[] => (db.prepare('SELECT * FROM segments WHERE conversation = ? ORDER BY started_at').all(conversation) as Raw[]).map(segmentOf),
    /** 表に載っている Claude Code の session id の全部。見るだけの一覧から、持つ会話を外すのに使う。 */
    sessionIds: (): Set<string> => new Set((db.prepare('SELECT claude_session_id FROM segments').all() as Raw[]).map((r) => String(r.claude_session_id))),
    /** id の区切りの終わりを書く。endedBy を省くと、終わりを消して続きにする（端末から引き取り直したとき）。 */
    endSegment: (conversation: string, claudeSessionId: string, endedBy?: string): void => {
      db.prepare('UPDATE segments SET ended_by = ? WHERE conversation = ? AND claude_session_id = ?').run(endedBy ?? null, conversation, claudeSessionId);
    },
    /** 会話ログが実際にある場所が分かったときだけ書く。 */
    setTranscriptPath: (conversation: string, claudeSessionId: string, path: string): void => {
      db.prepare('UPDATE segments SET transcript_path = ? WHERE conversation = ? AND claude_session_id = ?').run(path, conversation, claudeSessionId);
    },
    /** 送信は流す前にここへ書く。同じ clientId があれば書かない。 */
    putDelivery: (d: DeliveryRow): void => {
      db.prepare('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(d.clientId, d.uuid, d.conversation, d.text, JSON.stringify(d.sender), d.state, d.reason ?? null, d.createdAt);
    },
    delivery: (clientId: string): DeliveryRow | undefined => {
      const r = db.prepare('SELECT * FROM deliveries WHERE client_id = ?').get(clientId) as Raw | undefined;
      return r && deliveryOf(r);
    },
    setDelivery: (clientId: string, state: DeliveryState, reason?: string): void => {
      db.prepare('UPDATE deliveries SET state = ?, reason = ? WHERE client_id = ?').run(state, reason ?? null, clientId);
    },
    /** 古い順。conversation を省くと全会話。settled が偽なら、終わっていないものだけ。 */
    deliveries: (opts: { conversation?: string; settled: boolean }): DeliveryRow[] => {
      const rows = (opts.conversation === undefined
        ? db.prepare('SELECT * FROM deliveries ORDER BY created_at, rowid').all()
        : db.prepare('SELECT * FROM deliveries WHERE conversation = ? ORDER BY created_at, rowid').all(opts.conversation)) as Raw[];
      return rows.map(deliveryOf).filter((d) => opts.settled || !SETTLED.includes(d.state));
    },
    writer: (conversation: string): WriterRow | undefined => {
      const r = db.prepare('SELECT * FROM writers WHERE conversation = ?').get(conversation) as Raw | undefined;
      return r && writerOf(r);
    },
    writers: (): WriterRow[] => (db.prepare('SELECT * FROM writers').all() as Raw[]).map(writerOf),
    /** 書き手を置く。undefined で none に戻す。受け渡しの決まりは writers.ts が守る。 */
    setWriter: (conversation: string, w: Omit<WriterRow, 'conversation'> | undefined): void => {
      if (!w) return void db.prepare('DELETE FROM writers WHERE conversation = ?').run(conversation);
      db.prepare('INSERT OR REPLACE INTO writers VALUES (?, ?, ?, ?, ?)').run(conversation, w.kind, w.pid ?? null, w.startedAt, w.terminal ?? null);
    },
    close: (): void => db.close(),
  };
};

export type ConversationStore = ReturnType<typeof createConversationStore>;
