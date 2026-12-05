// サーバーとホスト（Electron のメイン）の間の約束。ホストは型だけを import する。

export const TOKEN_HEADER = 'x-durun-token';
export const TOKEN_FILE_NAME = 'native-token';

export const PATHS = {
  events: '/api/host/events',
  leases: '/api/host/leases',
  reply: '/api/host/reply/',
  sessions: '/api/host/sessions',
} as const;

export type PaneLease = { paneId: string; sessionId: string; expiresAt: number; url: string; title: string };
export type PaneMethod = 'snapshot' | 'navigate' | 'click' | 'type' | 'scroll' | 'screenshot';
/** サーバーからホストへ送る、エージェントの呼び出し。 */
export type PaneCall = { id: string; paneId: string; sessionId: string; method: PaneMethod; params: Record<string, unknown> };
export type PaneReply = { text?: string; image?: string; error?: string };
export type LiveSession = { id: string; name: string; status: string };

// ─── アプリをまたぐイベントと、資源の差分 ─────────────────────────────────────

export const BUS_PATHS = {
  stream: '/api/host/bus',
  apps: '/api/host/bus/apps',
  awake: '/api/host/bus/awake',
  emit: '/api/host/bus/emit',
  resource: '/api/host/resources/',
} as const;

/** アプリがマニフェストに宣言したイベント。 */
export type AppEvents = { id: string; emits: string[]; subscribes: string[] };

/** 画面へ流す 1 件。event は通知だけで保存しない。delta と reset は資源の版をたどる。 */
export type BusMessage =
  /** サーバーを起こした回の印。変わったら、手元の版はすべて捨てて取り直す。 */
  | { kind: 'hello'; epoch: string }
  /** to は、受け取るアプリの id。休んでいるアプリは含めない。 */
  | { kind: 'event'; name: string; source: string; resource?: string; rev?: number; to: string[] }
  | { kind: 'delta'; resource: string; from: number; to: number; patch: unknown }
  /** 続きを渡せない。全量を取り直す。 */
  | { kind: 'reset'; resource: string; rev: number };

export type ResourceSnapshot<V = unknown> = { rev: number; value: V };

/** 再接続のとき、画面が手元に持つ版。epoch が違えば、サーバーは全資源を reset で返す。 */
export type BusSince = { epoch: string; revs: Record<string, number> };

/** sessions 資源の差分。 */
export type SessionsPatch = { upsert: LiveSession[]; remove: string[] };
