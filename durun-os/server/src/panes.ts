// ホストのブラウザペインを、人間が貸したセッションにだけ MCP ツールで操作させる。
// ペインと貸し出しの権威はホストにある。サーバーは貸し出しの写しを持ち、ツールの呼び出しをホストへ中継する。
import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { PaneCall, PaneLease, PaneMethod, PaneReply } from './protocol.ts';

type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type ToolResult = { content: ToolContent[]; isError?: boolean };

const CALL_TIMEOUT_MS = 30_000;
const KEEPALIVE_MS = 15_000;

let host: ServerResponse | undefined;
let leases: PaneLease[] = [];
const pending = new Map<string, { resolve: (r: PaneReply) => void; timer: NodeJS.Timeout }>();

const settle = (id: string, reply: PaneReply): boolean => {
  const p = pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  p.resolve(reply);
  return true;
};

/** ホストからの接続。ホストは 1 つなので、つなぎ直したら前の接続を捨てる。 */
export const streamHost = (res: ServerResponse): void => {
  host?.end();
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  // 本文を書くまで応答の頭が送られず、ホストはつながったと分からない。
  res.write(': connected\n\n');
  host = res;
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
  res.on('close', () => {
    clearInterval(keepalive);
    if (host !== res) return;
    host = undefined;
    leases = [];
    for (const id of [...pending.keys()]) settle(id, { error: 'ネイティブ版のウィンドウが閉じました。' });
  });
};

const isLease = (v: unknown): v is PaneLease => {
  const l = v as PaneLease;
  return typeof l?.paneId === 'string' && typeof l.sessionId === 'string' && typeof l.expiresAt === 'number' && typeof l.url === 'string' && typeof l.title === 'string';
};

/** ホストが、今の貸し出しを丸ごと送ってくる。 */
export const setLeases = (body: unknown): void => {
  const list = (body as { leases?: unknown })?.leases;
  leases = Array.isArray(list) ? list.filter(isLease) : [];
};

export const answerCall = (id: string, body: unknown): boolean => {
  const b = body as PaneReply;
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  return settle(id, { text: str(b?.text), image: str(b?.image), error: str(b?.error) });
};

/** セッションが使えるペインを選ぶ。使えなければ、人間に何を頼めばよいかを返す。 */
export const pickLease = (all: PaneLease[], sessionId: string, paneId: string | undefined, now: number, connected: boolean): PaneLease | string => {
  if (!connected) return 'ネイティブ版が動いていません。ブラウザペインは、ネイティブ版のウィンドウで人間が貸したときだけ使えます。';
  const mine = all.filter((l) => l.sessionId === sessionId && l.expiresAt > now);
  if (!mine.length) return 'このセッションに貸しているブラウザペインはありません。人間に、ネイティブ版のペインの「セッションに貸す」でこのセッションを選んでもらってください。';
  if (paneId === undefined) return mine.length === 1 ? (mine[0] as PaneLease) : `貸しているペインが ${mine.length} 枚あります。pane に次のどれかを渡してください: ${mine.map((l) => `${l.paneId}（${l.title}）`).join('、')}`;
  return mine.find((l) => l.paneId === paneId) ?? `ペイン ${paneId} はこのセッションに貸していないか、期限が切れました。`;
};

// ホストは貸し出しの権威なので、呼び手のセッションも渡して、ホストの側でも確かめさせる。
const relay = (lease: PaneLease, method: PaneMethod, params: Record<string, unknown>): Promise<PaneReply> =>
  new Promise((resolve) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => settle(id, { error: `ペインが ${CALL_TIMEOUT_MS / 1000} 秒以内に答えませんでした。` }), CALL_TIMEOUT_MS);
    pending.set(id, { resolve, timer });
    const call: PaneCall = { id, paneId: lease.paneId, sessionId: lease.sessionId, method, params };
    host?.write(`data: ${JSON.stringify(call)}\n\n`);
  });

const METHOD_OF: Record<string, PaneMethod> = {
  pane_snapshot: 'snapshot',
  pane_navigate: 'navigate',
  pane_click: 'click',
  pane_type: 'type',
  pane_scroll: 'scroll',
  pane_screenshot: 'screenshot',
};

const fail = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

export const callPaneTool = async (name: string, sessionId: string, args: Record<string, unknown>): Promise<ToolResult> => {
  const method = METHOD_OF[name];
  if (!method) return fail(`知らないツールです: ${name}`);
  const lease = pickLease(leases, sessionId, typeof args.pane === 'string' ? args.pane : undefined, Date.now(), host !== undefined);
  if (typeof lease === 'string') return fail(lease);
  const { pane: _, ...params } = args;
  const reply = await relay(lease, method, params);
  if (reply.error) return fail(reply.error);
  const content: ToolContent[] = [];
  if (reply.text) content.push({ type: 'text', text: reply.text });
  if (reply.image) content.push({ type: 'image', data: reply.image, mimeType: 'image/png' });
  return { content };
};

const PANE = { type: 'string', description: '貸しているペインが複数あるときだけ、操作するペインの id。' };
const REF = { type: 'string', description: 'pane_snapshot が返した要素の ref（例: e12）。' };

export const PANE_TOOLS = [
  {
    name: 'pane_snapshot',
    description: '人間がこのセッションに貸したブラウザペインの、URL、タイトル、アクセシビリティツリーを返す。各要素に ref が付き、pane_click と pane_type に渡す。クッキーとストレージは読めない。',
    inputSchema: { type: 'object', properties: { pane: PANE } },
  },
  {
    name: 'pane_navigate',
    description: '貸されたブラウザペインで URL を開く。history で戻る・進む・再読み込みをする。',
    inputSchema: { type: 'object', properties: { pane: PANE, url: { type: 'string' }, history: { type: 'string', enum: ['back', 'forward', 'reload'] } } },
  },
  {
    name: 'pane_click',
    description: '貸されたブラウザペインで、ref の要素の中央をクリックする。',
    inputSchema: { type: 'object', properties: { pane: PANE, ref: REF }, required: ['ref'] },
  },
  {
    name: 'pane_type',
    description: '貸されたブラウザペインで文字を入力する。ref を渡すと、その要素をクリックしてから入力する。submit が true なら最後に Enter を押す。',
    inputSchema: { type: 'object', properties: { pane: PANE, ref: REF, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['text'] },
  },
  {
    name: 'pane_scroll',
    description: '貸されたブラウザペインを縦にスクロールする。dy はピクセルで、正なら下へ。',
    inputSchema: { type: 'object', properties: { pane: PANE, dy: { type: 'number' } }, required: ['dy'] },
  },
  {
    name: 'pane_screenshot',
    description: '貸されたブラウザペインの見えている範囲を PNG で返す。',
    inputSchema: { type: 'object', properties: { pane: PANE } },
  },
];
