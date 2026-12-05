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
