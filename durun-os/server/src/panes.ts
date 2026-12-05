// ホストのブラウザペインを、人間が貸したセッションにだけ durun-os browser の命令で操作させる。
// ペインと貸し出しの権威はホストにある。サーバーは貸し出しの写しを持ち、命令をホストへ中継する。
import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { type Command, text, type ToolResult } from './commands.ts';
import type { PaneCall, PaneLease, PaneMethod, PaneReply } from './protocol.ts';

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

const PANE_ARG = '貸しているペインが複数あるときだけ、操作するペインの id';

/** 貸されたペインを選び、ホストへ中継して、答えをツールの結果にする。 */
const onPane =
  (method: PaneMethod) =>
  async (sessionId: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const { pane, ...params } = args;
    const lease = pickLease(leases, sessionId, typeof pane === 'string' ? pane : undefined, Date.now(), host !== undefined);
    if (typeof lease === 'string') return text(lease, true);
    const reply = await relay(lease, method, params);
    if (reply.error) return text(reply.error, true);
    const content: ToolResult['content'] = [];
    if (reply.text) content.push({ type: 'text', text: reply.text });
    if (reply.image) content.push({ type: 'image', data: reply.image, mimeType: 'image/png' });
    return { content };
  };

/** durun-os browser の命令。人間がこのセッションに貸したペインだけを操作する。 */
export const BROWSER_COMMANDS: Command[] = [
  { scope: 'browser', verb: 'snapshot', summary: 'URL、タイトル、アクセシビリティツリーを返す。各要素に ref（e12 など）が付く。クッキーとストレージは読めない', args: { pane: PANE_ARG }, run: onPane('snapshot') },
  { scope: 'browser', verb: 'navigate', summary: 'URL を開くか、履歴を移る', args: { url: '開く URL', history: 'back・forward・reload のどれか（url の代わり）', pane: PANE_ARG }, run: onPane('navigate') },
  { scope: 'browser', verb: 'click', summary: 'ref の要素の中央をクリックする', args: { ref: 'snapshot が返した ref', pane: PANE_ARG }, run: onPane('click') },
  { scope: 'browser', verb: 'type', summary: '文字を入力する', args: { text: '入力する文字', ref: '先にクリックする要素の ref（省略可）', submit: 'true なら最後に Enter を押す', pane: PANE_ARG }, run: onPane('type') },
  { scope: 'browser', verb: 'scroll', summary: '縦にスクロールする', args: { dy: 'ピクセル。正なら下へ', pane: PANE_ARG }, run: onPane('scroll') },
  { scope: 'browser', verb: 'screenshot', summary: '見えている範囲を PNG で返す', args: { pane: PANE_ARG }, run: onPane('screenshot') },
];
