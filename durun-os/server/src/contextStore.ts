// コンテキストの表。会話の表と同じ SQLite に置き、会話の id で結ぶ。資料の本文は表に入れず、ファイルに置く（docFiles）。
import type { DatabaseSync } from 'node:sqlite';
import type { Intent } from '@durun-os/sdk';
import type { ContextMember, ContextNote, ContextNoteKind, ContextRef, ContextTask, ContextTaskState } from '@durun-os/sdk/contexts';
import type { Sender } from '@durun-os/sdk/sessions';

export type ContextRow = { id: string; name: string; goal: string; state: 'open' | 'closed'; createdAt: number; updatedAt: number };
export type MemberRow = ContextMember & { context: string };
export type RefRow = ContextRef & { context: string };
export type TaskRow = ContextTask & { context: string };
export type NoteRow = ContextNote & { context: string };

// 会話は必ず 1 つのコンテキストに属するので、会話の id を members の主キーにする。
const SCHEMA = `
CREATE TABLE IF NOT EXISTS contexts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS context_members (
  conversation TEXT PRIMARY KEY, context TEXT NOT NULL, role TEXT, started_by TEXT NOT NULL, joined_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS context_refs (
  id TEXT PRIMARY KEY, context TEXT NOT NULL, kind TEXT NOT NULL, intent TEXT NOT NULL, title TEXT NOT NULL,
  added_by TEXT NOT NULL, added_at INTEGER NOT NULL, owner TEXT
);
CREATE TABLE IF NOT EXISTS context_tasks (
  id TEXT PRIMARY KEY, context TEXT NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL,
  parent TEXT, blocked_by TEXT, ref TEXT, assignee TEXT
);
CREATE TABLE IF NOT EXISTS context_notes (
  id TEXT PRIMARY KEY, context TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, written_by TEXT NOT NULL, at INTEGER NOT NULL
);`;

type Raw = Record<string, string | number | null>;

const contextOf = (r: Raw): ContextRow => ({
  id: String(r.id),
  name: String(r.name),
  goal: String(r.goal),
  state: r.state === 'closed' ? 'closed' : 'open',
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

const memberOf = (r: Raw): MemberRow => ({
  context: String(r.context),
  conversation: String(r.conversation),
  ...(r.role === null ? {} : { role: String(r.role) }),
  startedBy: JSON.parse(String(r.started_by)) as Sender,
  joinedAt: Number(r.joined_at),
});

const refOf = (r: Raw): RefRow => ({
  context: String(r.context),
  id: String(r.id),
  kind: r.kind === 'link' ? 'link' : 'doc',
  intent: JSON.parse(String(r.intent)) as Intent,
  title: String(r.title),
  addedBy: JSON.parse(String(r.added_by)) as Sender,
  addedAt: Number(r.added_at),
  ...(r.owner === null ? {} : { owner: String(r.owner) }),
});

const taskOf = (r: Raw): TaskRow => ({
  context: String(r.context),
  id: String(r.id),
  title: String(r.title),
  state: String(r.state) as ContextTaskState,
  ...(r.parent === null ? {} : { parent: String(r.parent) }),
  ...(r.blocked_by === null ? {} : { blockedBy: JSON.parse(String(r.blocked_by)) as string[] }),
  ...(r.ref === null ? {} : { ref: String(r.ref) }),
  ...(r.assignee === null ? {} : { assignee: String(r.assignee) }),
});

// CREATE TABLE IF NOT EXISTS は今ある表に列を足さないので、担当の列が無い表にはここで足す。
const addOwnerColumn = (db: DatabaseSync): void => {
  if (!(db.prepare('PRAGMA table_info(context_refs)').all() as Raw[]).some((c) => c.name === 'owner')) db.exec('ALTER TABLE context_refs ADD COLUMN owner TEXT');
};
const noteOf = (r: Raw): NoteRow => ({
  context: String(r.context),
  id: String(r.id),
  kind: String(r.kind) as ContextNoteKind,
  text: String(r.text),
  by: JSON.parse(String(r.written_by)) as Sender,
  at: Number(r.at),
});

/** 会話の表（conversations）がある SQLite を受ける。 */
export const createContextStore = (db: DatabaseSync) => {
  db.exec(SCHEMA);
  addOwnerColumn(db);
  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  const insertContext = (c: ContextRow): void => {
    db.prepare('INSERT INTO contexts VALUES (?, ?, ?, ?, ?, ?)').run(c.id, c.name, c.goal, c.state, c.createdAt, c.updatedAt);
  };
  const insertMember = (m: MemberRow): void => {
    db.prepare('INSERT OR REPLACE INTO context_members VALUES (?, ?, ?, ?, ?)').run(m.conversation, m.context, m.role ?? null, JSON.stringify(m.startedBy), m.joinedAt);
  };
  return {
    all: (): ContextRow[] => (db.prepare('SELECT * FROM contexts ORDER BY updated_at DESC').all() as Raw[]).map(contextOf),
    get: (id: string): ContextRow | undefined => {
      const r = db.prepare('SELECT * FROM contexts WHERE id = ?').get(id) as Raw | undefined;
      return r && contextOf(r);
    },
    /** コンテキストと最初の会話を 1 回の書き込みで確定させる。会話がどこにも属さない時間を作らない。 */
    create: (c: ContextRow, first: MemberRow): void => tx(() => (insertContext(c), insertMember(first))),
    join: (m: MemberRow, updatedAt: number): void =>
      tx(() => {
        insertMember(m);
        db.prepare('UPDATE contexts SET updated_at = ? WHERE id = ?').run(updatedAt, m.context);
      }),
    setState: (id: string, state: ContextRow['state'], updatedAt: number): void => void db.prepare('UPDATE contexts SET state = ?, updated_at = ? WHERE id = ?').run(state, updatedAt, id),
    members: (context: string): MemberRow[] => (db.prepare('SELECT * FROM context_members WHERE context = ? ORDER BY joined_at, rowid').all(context) as Raw[]).map(memberOf),
    memberOf: (conversation: string): MemberRow | undefined => {
      const r = db.prepare('SELECT * FROM context_members WHERE conversation = ?').get(conversation) as Raw | undefined;
      return r && memberOf(r);
    },
    /** 会話の表にあって、どのコンテキストにも属さない会話。古い順。 */
    orphans: (): { id: string; title: string; createdAt: number }[] =>
      (db.prepare('SELECT id, title, created_at FROM conversations WHERE id NOT IN (SELECT conversation FROM context_members) ORDER BY created_at, rowid').all() as Raw[]).map((r) => ({ id: String(r.id), title: String(r.title), createdAt: Number(r.created_at) })),
    addRef: (r: RefRow): void =>
      tx(() => {
        db.prepare('INSERT INTO context_refs VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(r.id, r.context, r.kind, JSON.stringify(r.intent), r.title, JSON.stringify(r.addedBy), r.addedAt, r.owner ?? null);
        db.prepare('UPDATE contexts SET updated_at = ? WHERE id = ?').run(r.addedAt, r.context);
      }),
    refs: (context: string): RefRow[] => (db.prepare('SELECT * FROM context_refs WHERE context = ? ORDER BY added_at, rowid').all(context) as Raw[]).map(refOf),
    setOwner: (context: string, id: string, owner: string | undefined, updatedAt: number): void =>
      tx(() => {
        db.prepare('UPDATE context_refs SET owner = ? WHERE id = ? AND context = ?').run(owner ?? null, id, context);
        db.prepare('UPDATE contexts SET updated_at = ? WHERE id = ?').run(updatedAt, context);
      }),
    /** まとめて 1 回で確定させる。置き換えた行は元の位置に残し、並びを足した順に保つ。 */
    putTasks: (context: string, rows: TaskRow[], updatedAt: number): void =>
      tx(() => {
        const put = db.prepare(
          'INSERT INTO context_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, state = excluded.state, parent = excluded.parent, blocked_by = excluded.blocked_by, ref = excluded.ref, assignee = excluded.assignee',
        );
        for (const t of rows) put.run(t.id, t.context, t.title, t.state, t.parent ?? null, t.blockedBy ? JSON.stringify(t.blockedBy) : null, t.ref ?? null, t.assignee ?? null);
        db.prepare('UPDATE contexts SET updated_at = ? WHERE id = ?').run(updatedAt, context);
      }),
    tasks: (context: string): TaskRow[] => (db.prepare('SELECT * FROM context_tasks WHERE context = ? ORDER BY rowid').all(context) as Raw[]).map(taskOf),
    addNote: (n: NoteRow): void =>
      tx(() => {
        db.prepare('INSERT INTO context_notes VALUES (?, ?, ?, ?, ?, ?)').run(n.id, n.context, n.kind, n.text, JSON.stringify(n.by), n.at);
        db.prepare('UPDATE contexts SET updated_at = ? WHERE id = ?').run(n.at, n.context);
      }),
    notes: (context: string): NoteRow[] => (db.prepare('SELECT * FROM context_notes WHERE context = ? ORDER BY rowid').all(context) as Raw[]).map(noteOf),
    ref: (id: string): RefRow | undefined => {
      const r = db.prepare('SELECT * FROM context_refs WHERE id = ?').get(id) as Raw | undefined;
      return r && refOf(r);
    },
  };
};

export type ContextStore = ReturnType<typeof createContextStore>;
