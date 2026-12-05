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

const ACTIONS: readonly PaneMethod[] = ['snapshot', 'navigate', 'click', 'type', 'scroll', 'screenshot'];

const fail = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

/** pane ツールの 1 回の呼び出し。action で操作を選ぶ。 */
export const callPane = async (sessionId: string, args: Record<string, unknown>): Promise<ToolResult> => {
  const { pane, action, ...params } = args;
  const method = ACTIONS.find((a) => a === action);
  if (!method) return fail(`action に ${ACTIONS.join('、')} のどれかを渡してください。`);
  const lease = pickLease(leases, sessionId, typeof pane === 'string' ? pane : undefined, Date.now(), host !== undefined);
  if (typeof lease === 'string') return fail(lease);
  const reply = await relay(lease, method, params);
  if (reply.error) return fail(reply.error);
  const content: ToolContent[] = [];
  if (reply.text) content.push({ type: 'text', text: reply.text });
  if (reply.image) content.push({ type: 'image', data: reply.image, mimeType: 'image/png' });
  return { content };
};

// 操作ごとにツールを分けず、1 つのツールの action で選ぶ。セッションの文脈に載るツールの定義を小さく保つため。
export const PANE_TOOL = {
  name: 'pane',
  description: [
    '人間がこのセッションに貸したブラウザペインを操作する。貸されている間だけ使える。action で操作を選ぶ。',
    'snapshot: URL、タイトル、アクセシビリティツリーを返す。各要素に ref（e12 など）が付く。クッキーとストレージは読めない。',
    'navigate: url を開く。history に back・forward・reload を渡すと履歴を移る。',
    'click: ref の要素の中央をクリックする。',
    'type: text を入力する。ref を渡すとその要素をクリックしてから入力し、submit が true なら最後に Enter を押す。',
    'scroll: dy ピクセルだけ縦にスクロールする（正なら下へ）。',
    'screenshot: 見えている範囲を PNG で返す。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ACTIONS },
      pane: { type: 'string', description: '貸しているペインが複数あるときだけ、操作するペインの id。' },
      url: { type: 'string' },
      history: { type: 'string', enum: ['back', 'forward', 'reload'] },
      ref: { type: 'string' },
      text: { type: 'string' },
      submit: { type: 'boolean' },
      dy: { type: 'number' },
    },
    required: ['action'],
  },
};

