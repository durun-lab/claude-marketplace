// 会話の表と id の列（segments）。Node の組み込みの node:sqlite に置き、書くたびに確定させる（終了のシグナルを当てにしない）。
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Attachment, Command, ConversationPlace, SeenIdentity, Sender, StartOptions, Undelivered } from '@durun-os/sdk/sessions';

export type ConversationRow = { id: string; claudeSessionId: string; cwd: string; title: string; createdAt: number; updatedAt: number; labels: Record<string, string> };
/** 覚えているものと違った、アカウントの身元。 */
/** 会話を起こすときに人間か呼び手が指定した値。指定の無い項目は Claude Code の既定に任せる。 */
export type LaunchChoice = Pick<StartOptions, 'model' | 'permissionMode'>;
export type SegmentRow = { conversation: string; claudeSessionId: string; transcriptPath?: string; startedBy: string; startedAt: number; endedBy?: string };

/**
 * 分かれた元か、引き継いだ前の会話。fork 先の行は uuid が振り直されるので、分かれ目を両側で覚える。
 * sourcePoint は元の会話ログの行の uuid（写した最後の行）、leaf は fork 先の会話ログの最後の行の uuid。
 */
export type OriginRow = { conversation: string; source: string; at: string; kind: 'fork' | 'rewind' | 'handover'; sourceSession: string; sourcePoint?: string; leaf?: string };
/** その場の rewind で、次の起動の resumeSessionAt に渡す行。起動して続きが書かれたら消す。 */
export type RewindRow = { conversation: string; claudeSessionId: string; at: string };
/** 会話ログに今書いているプロセス。行が無ければ書き手は none。 */
export type WriterRow = { conversation: string; kind: 'sdk' | 'terminal'; pid?: number; startedAt: number; terminal?: string };

/**
 * 一覧の外に置いた会話。at は置いた時刻。id は会話の表の id か、表に無い見るだけの会話の session id。
 * discarded は破棄した会話が持っていた session id で、残った会話ログが見るだけの会話として一覧に戻るのを防ぐ。
 */
export type PlaceRow = { place: ConversationPlace | 'discarded'; at: number };

/** 人間が付けた題名を入れる labels のキー。会話ログには書かず、消すと Claude Code の題名に戻る。 */
export const TITLE_LABEL = 'session-chat.title';

export type DeliveryState ='queued' | 'held' | 'writing' | 'accepted' | 'recorded' | 'failed' | 'cancelled';
export type AttachedFile = Pick<Attachment, 'name' | 'mediaType'>;
/** files は添付の名前と種類。中身は大きいので、流すときだけ attachments で読む。 */
export type DeliveryRow = { clientId: string; uuid: string; conversation: string; text: string; sender: Sender; state: DeliveryState; reason?: string; createdAt: number; files?: AttachedFile[]; dismissed?: boolean };
/** 終わった状態。これ以外は起こし直しの突き合わせの対象。 */
export const SETTLED: readonly DeliveryState[] = ['recorded', 'failed', 'cancelled'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, claude_session_id TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, labels TEXT NOT NULL DEFAULT '{}',
  model TEXT, permission_mode TEXT, mismatched_identity TEXT
);
CREATE TABLE IF NOT EXISTS segments (
  conversation TEXT NOT NULL, claude_session_id TEXT NOT NULL, transcript_path TEXT,
  started_by TEXT NOT NULL, started_at INTEGER NOT NULL, ended_by TEXT,
  PRIMARY KEY (conversation, claude_session_id)
);
CREATE TABLE IF NOT EXISTS origins (
  conversation TEXT PRIMARY KEY, source TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL,
  source_session TEXT NOT NULL, source_point TEXT, leaf TEXT
);
CREATE TABLE IF NOT EXISTS rewinds (conversation TEXT PRIMARY KEY, claude_session_id TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS deliveries (
  client_id TEXT PRIMARY KEY, uuid TEXT NOT NULL, conversation TEXT NOT NULL, text TEXT NOT NULL, sender TEXT NOT NULL,
  state TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deliveries_by_conversation ON deliveries (conversation, state);
CREATE TABLE IF NOT EXISTS delivery_attachments (client_id TEXT PRIMARY KEY, files TEXT NOT NULL, attachments TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS delivery_lost_files (client_id TEXT PRIMARY KEY, files TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slash_commands (conversation TEXT PRIMARY KEY, dir TEXT NOT NULL, commands TEXT NOT NULL, seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS places (id TEXT PRIMARY KEY, archived_at INTEGER, trashed_at INTEGER, discarded_at INTEGER);
CREATE TABLE IF NOT EXISTS writers (
  conversation TEXT PRIMARY KEY, kind TEXT NOT NULL, pid INTEGER, started_at INTEGER NOT NULL, terminal TEXT
);`;

type Raw = Record<string, string | number | null>;

// CREATE TABLE IF NOT EXISTS は今ある表に列を足さないので、後から増えた列が無い表にはここで足す。
const ADDED_COLUMNS = [
  ['conversations', 'model', 'TEXT'],
  ['conversations', 'permission_mode', 'TEXT'],
  ['conversations', 'mismatched_identity', 'TEXT'],
] as const;
const addColumns = (db: DatabaseSync): void => {
  for (const [table, column, type] of ADDED_COLUMNS) {
    if (!(db.prepare(`PRAGMA table_info(${table})`).all() as Raw[]).some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
};

/** 片付けた印の表を持たない DB の失敗は、人間に知らせる前のもので片付ける口も無かった。表を作るときに片付けたものとし、要対応に並べない。 */
const createDismissed = (db: DatabaseSync): void => {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'delivery_dismissed'").get()) return;
  // 表だけができて落ちると、次の起動で過去の失敗を見分けられない。
  db.exec("BEGIN; CREATE TABLE delivery_dismissed (client_id TEXT PRIMARY KEY); INSERT INTO delivery_dismissed SELECT client_id FROM deliveries WHERE state = 'failed'; COMMIT;");
};

const rowOf = (r: Raw): ConversationRow => {
  const labels = JSON.parse(String(r.labels)) as Record<string, string>;
  return {
    id: String(r.id),
    claudeSessionId: String(r.claude_session_id),
    cwd: String(r.cwd),
    title: labels[TITLE_LABEL] ?? String(r.title),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    labels,
  };
};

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
  ...(r.files === null ? {} : { files: JSON.parse(String(r.files)) as AttachedFile[] }),
  ...(r.dismissed === null ? {} : { dismissed: true }),
});

const DELIVERIES =
  'SELECT d.*, COALESCE(a.files, l.files) AS files, x.client_id AS dismissed FROM deliveries d LEFT JOIN delivery_attachments a ON a.client_id = d.client_id LEFT JOIN delivery_lost_files l ON l.client_id = d.client_id LEFT JOIN delivery_dismissed x ON x.client_id = d.client_id';

/** 会話の表とコンテキストの表が使う 1 つの SQLite。path に ':memory:' を渡すと、ファイルを作らない（テスト用）。 */
export const openDatabase = (path: string): DatabaseSync => {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  return new DatabaseSync(path);
};

/** 文字列を渡すとその場所を開く。開いた SQLite を渡すと、ほかの表と同じファイルに置く。 */
export const createConversationStore = (target: string | DatabaseSync) => {
  const db = typeof target === 'string' ? openDatabase(target) : target;
  db.exec(SCHEMA);
  addColumns(db);
  createDismissed(db);
  // 添付と送信の行は別々に書くので、途中で落ちると、これから流す送信のどれにも属さない添付が残る。
  db.prepare('DELETE FROM delivery_attachments WHERE client_id NOT IN (SELECT client_id FROM deliveries WHERE state NOT IN (SELECT value FROM json_each(?)))').run(JSON.stringify(SETTLED));
  return {
    all: (): ConversationRow[] => (db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC').all() as Raw[]).map(rowOf),
    get: (id: string): ConversationRow | undefined => {
      const r = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Raw | undefined;
      return r && rowOf(r);
    },
    insert: (c: ConversationRow): void => {
      db.prepare('INSERT INTO conversations (id, claude_session_id, cwd, title, created_at, updated_at, labels) VALUES (?, ?, ?, ?, ?, ?, ?)').run(c.id, c.claudeSessionId, c.cwd, c.title, c.createdAt, c.updatedAt, JSON.stringify(c.labels));
    },
    touch: (id: string, patch: { title?: string; updatedAt: number }): void => {
      db.prepare('UPDATE conversations SET title = COALESCE(?, title), updated_at = ? WHERE id = ?').run(patch.title ?? null, patch.updatedAt, id);
    },
    setLabels: (id: string, labels: Record<string, string>): void => {
      db.prepare('UPDATE conversations SET labels = ? WHERE id = ?').run(JSON.stringify(labels), id);
    },
    launch: (id: string): LaunchChoice => {
      const r = db.prepare('SELECT model, permission_mode FROM conversations WHERE id = ?').get(id) as Raw | undefined;
      return { ...(r?.model ? { model: String(r.model) } : {}), ...(r?.permission_mode ? { permissionMode: String(r.permission_mode) } : {}) };
    },
    /** 指定をまるごと置き換える。省いた項目は指定なしに戻る。 */
    setLaunch: (id: string, c: LaunchChoice): void => {
      db.prepare('UPDATE conversations SET model = ?, permission_mode = ? WHERE id = ?').run(c.model ?? null, c.permissionMode ?? null, id);
    },
    /** 覚えているものと違った身元。サーバーを起こし直しても、人間が確かめるまで送信を止めておけるよう表に置く。 */
    mismatch: (id: string): SeenIdentity | undefined => {
      const r = db.prepare('SELECT mismatched_identity AS seen FROM conversations WHERE id = ?').get(id) as Raw | undefined;
      return r?.seen ? (JSON.parse(String(r.seen)) as SeenIdentity) : undefined;
    },
    /** seen を省くと、確かめ済みにする。 */
    setMismatch: (id: string, seen?: SeenIdentity): void => {
      db.prepare('UPDATE conversations SET mismatched_identity = ? WHERE id = ?').run(seen ? JSON.stringify(seen) : null, id);
    },
    addSegment: (s: SegmentRow): void => {
      db.prepare('INSERT OR IGNORE INTO segments VALUES (?, ?, ?, ?, ?, ?)').run(s.conversation, s.claudeSessionId, s.transcriptPath ?? null, s.startedBy, s.startedAt, s.endedBy ?? null);
    },
    /** 今の id を閉じて次の id を列に足し、会話の今の id を替える。1 つの取引にする。 */
    nextSegment: (conversation: string, next: SegmentRow, endedBy: string): void => {
      db.exec('BEGIN');
      try {
        db.prepare('UPDATE segments SET ended_by = ? WHERE conversation = ? AND ended_by IS NULL').run(endedBy, conversation);
        db.prepare('INSERT OR IGNORE INTO segments VALUES (?, ?, ?, ?, ?, ?)').run(conversation, next.claudeSessionId, next.transcriptPath ?? null, next.startedBy, next.startedAt, null);
        db.prepare('UPDATE conversations SET claude_session_id = ? WHERE id = ?').run(next.claudeSessionId, conversation);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    setOrigin: (o: OriginRow): void => {
      db.prepare('INSERT OR REPLACE INTO origins VALUES (?, ?, ?, ?, ?, ?, ?)').run(o.conversation, o.source, o.at, o.kind, o.sourceSession, o.sourcePoint ?? null, o.leaf ?? null);
    },
    origin: (conversation: string): OriginRow | undefined => {
      const r = db.prepare('SELECT * FROM origins WHERE conversation = ?').get(conversation) as Raw | undefined;
      if (!r) return undefined;
      return {
        conversation,
        source: String(r.source),
        at: String(r.at),
        kind: r.kind === 'rewind' || r.kind === 'handover' ? r.kind : 'fork',
        sourceSession: String(r.source_session),
        ...(r.source_point === null ? {} : { sourcePoint: String(r.source_point) }),
        ...(r.leaf === null ? {} : { leaf: String(r.leaf) }),
      };
    },
    setRewind: (r: RewindRow): void => {
      db.prepare('INSERT OR REPLACE INTO rewinds VALUES (?, ?, ?)').run(r.conversation, r.claudeSessionId, r.at);
    },
    clearRewind: (conversation: string): void => {
      db.prepare('DELETE FROM rewinds WHERE conversation = ?').run(conversation);
    },
    rewind: (conversation: string): RewindRow | undefined => {
      const r = db.prepare('SELECT * FROM rewinds WHERE conversation = ?').get(conversation) as Raw | undefined;
      return r ? { conversation, claudeSessionId: String(r.claude_session_id), at: String(r.at) } : undefined;
    },
    place: (id: string): PlaceRow | undefined => {
      const r = db.prepare('SELECT * FROM places WHERE id = ?').get(id) as Raw | undefined;
      if (!r) return undefined;
      const [place, at] = r.discarded_at !== null ? (['discarded', r.discarded_at] as const) : r.trashed_at !== null ? (['trash', r.trashed_at] as const) : (['archive', r.archived_at] as const);
      return { place, at: Number(at) };
    },
    /** アーカイブからゴミ箱へ移しても、アーカイブした時刻は残す。戻すときに元の場所が分かるようにするため。 */
    putPlace: (id: string, place: ConversationPlace, at: number): void => {
      const column = place === 'archive' ? 'archived_at' : 'trashed_at';
      db.prepare(`INSERT INTO places (id, ${column}) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET ${column} = excluded.${column}`).run(id, at);
    },
    /** 置いた場所から 1 つ戻す。ゴミ箱なら、アーカイブにあったものはアーカイブへ、ほかは一覧へ戻る。 */
    takeBack: (id: string): void => {
      db.prepare('DELETE FROM places WHERE id = ? AND (trashed_at IS NULL OR archived_at IS NULL)').run(id);
      db.prepare('UPDATE places SET trashed_at = NULL WHERE id = ?').run(id);
    },
    clearPlace: (id: string): void => void db.prepare('DELETE FROM places WHERE id = ?').run(id),
    /** 会話の行を全部消し、持っていた session id を破棄済みとして残す。呼び手の取引の中で呼ぶ。引き継ぎの途中の会話を消すときは、次の会話の元を前の会話に付け替える。 */
    forget: (id: string, at: number): void => {
      const sessions = (db.prepare('SELECT claude_session_id FROM segments WHERE conversation = ?').all(id) as Raw[]).map((r) => String(r.claude_session_id));
      db.prepare(
        "UPDATE origins SET source = prev.source, at = prev.at, source_session = prev.source_session FROM (SELECT * FROM origins WHERE conversation = ? AND kind = 'handover') AS prev WHERE origins.source = ? AND origins.kind = 'handover'",
      ).run(id, id);
      db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
      db.prepare('DELETE FROM places WHERE id = ?').run(id);
      for (const table of ['delivery_attachments', 'delivery_dismissed', 'delivery_lost_files']) db.prepare(`DELETE FROM ${table} WHERE client_id IN (SELECT client_id FROM deliveries WHERE conversation = ?)`).run(id);
      for (const table of ['segments', 'origins', 'rewinds', 'deliveries', 'writers', 'slash_commands']) db.prepare(`DELETE FROM ${table} WHERE conversation = ?`).run(id);
      for (const s of sessions) db.prepare('INSERT OR REPLACE INTO places (id, discarded_at) VALUES (?, ?)').run(s, at);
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
    putDelivery: (d: DeliveryRow, attachments: Attachment[] = []): void => {
      if (attachments.length) db.prepare('INSERT OR IGNORE INTO delivery_attachments VALUES (?, ?, ?)').run(d.clientId, JSON.stringify(d.files ?? []), JSON.stringify(attachments));
      db.prepare('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(d.clientId, d.uuid, d.conversation, d.text, JSON.stringify(d.sender), d.state, d.reason ?? null, d.createdAt);
    },
    /** 送信に添えたものの中身。 */
    attachments: (clientId: string): Attachment[] => {
      const r = db.prepare('SELECT attachments FROM delivery_attachments WHERE client_id = ?').get(clientId) as Raw | undefined;
      return r ? (JSON.parse(String(r.attachments)) as Attachment[]) : [];
    },
    delivery: (clientId: string): DeliveryRow | undefined => {
      const r = db.prepare(`${DELIVERIES} WHERE d.client_id = ?`).get(clientId) as Raw | undefined;
      return r && deliveryOf(r);
    },
    /** 流したが、届いた知らせがまだ無い送信があるか。一覧を作るたびに会話ごとに読む。 */
    hasWriting: (conversation: string): boolean => db.prepare("SELECT 1 FROM deliveries WHERE conversation = ? AND state = 'writing' LIMIT 1").get(conversation) !== undefined,
    /** 会話ログには送り手が残らないので、送信の表から発言の uuid で引く。 */
    senders: (conversation: string, uuids: string[]): Map<string, DeliveryRow['sender']> =>
      new Map((db.prepare('SELECT uuid, sender FROM deliveries WHERE conversation = ? AND uuid IN (SELECT value FROM json_each(?))').all(conversation, JSON.stringify(uuids)) as Raw[]).map((r) => [String(r.uuid), JSON.parse(String(r.sender)) as DeliveryRow['sender']])),
    /** 終わった送信は二度と流さず、添付を読む口も無いので、大きい添付の中身をここで捨てる。 */
    setDelivery: (clientId: string, state: DeliveryState, reason?: string): void => {
      if (state === 'failed') db.prepare('INSERT OR REPLACE INTO delivery_lost_files SELECT client_id, files FROM delivery_attachments WHERE client_id = ?').run(clientId);
      if (SETTLED.includes(state)) db.prepare('DELETE FROM delivery_attachments WHERE client_id = ?').run(clientId);
      db.prepare('UPDATE deliveries SET state = ?, reason = ? WHERE client_id = ?').run(state, reason ?? null, clientId);
    },
    /** 届かなかった送信を、片付けたものにする（off で戻す）。片付けたものは人間の数えに入れない。 */
    setDismissed: (clientId: string, on: boolean): void => {
      db.prepare(on ? 'INSERT OR IGNORE INTO delivery_dismissed VALUES (?)' : 'DELETE FROM delivery_dismissed WHERE client_id = ?').run(clientId);
    },
    /** 届かず、まだ片付けていない送信。一覧を作るたびに会話ごとに読む。 */
    undelivered: (conversation: string): Undelivered[] =>
      (db.prepare("SELECT client_id, reason FROM deliveries WHERE conversation = ? AND state = 'failed' AND client_id NOT IN (SELECT client_id FROM delivery_dismissed) ORDER BY created_at, rowid").all(conversation) as Raw[]).map((r) => ({
        clientId: String(r.client_id),
        reason: String(r.reason ?? ''),
      })),
    setDeliveryText: (clientId: string, text: string): void => {
      db.prepare('UPDATE deliveries SET text = ? WHERE client_id = ?').run(text, clientId);
    },
    /** まだ流していない送信を、引き継いだ次の会話の列へ移す。流している途中だったものも、流し直せるよう列に戻す。 */
    moveDelivery: (clientId: string, to: string): void => {
      db.prepare("UPDATE deliveries SET conversation = ?, state = 'queued', reason = NULL WHERE client_id = ?").run(to, clientId);
    },
    /** 送信を、状態と理由を変えずに別の会話へ付け替える。 */
    reassignDelivery: (clientId: string, to: string): void => {
      db.prepare('UPDATE deliveries SET conversation = ? WHERE client_id = ?').run(to, clientId);
    },
    /** 古い順。conversation を省くと全会話。settled が偽なら、終わっていないものだけ。 */
    deliveries: (opts: { conversation?: string; settled: boolean }): DeliveryRow[] => {
      const rows = (opts.conversation === undefined
        ? db.prepare(`${DELIVERIES} ORDER BY d.created_at, d.rowid`).all()
        : db.prepare(`${DELIVERIES} WHERE d.conversation = ? ORDER BY d.created_at, d.rowid`).all(opts.conversation)) as Raw[];
      return rows.map(deliveryOf).filter((d) => opts.settled || !SETTLED.includes(d.state));
    },
    /** 起動したときに分かったコマンドの一覧。dir は作業フォルダの照合のキー（dirKey）。 */
    putCommands: (conversation: string, dir: string, commands: Command[], seenAt: number): void => {
      db.prepare('INSERT OR REPLACE INTO slash_commands VALUES (?, ?, ?, ?)').run(conversation, dir, JSON.stringify(commands), seenAt);
    },
    /** その会話で覚えた一覧。無ければ、同じ作業フォルダでいちばん新しく覚えたもの。 */
    commands: (conversation: string, dir: string): Command[] => {
      const r = db.prepare('SELECT commands FROM slash_commands WHERE conversation = ? OR dir = ? ORDER BY conversation = ? DESC, seen_at DESC LIMIT 1').get(conversation, dir, conversation) as Raw | undefined;
      return r ? (JSON.parse(String(r.commands)) as Command[]) : [];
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
