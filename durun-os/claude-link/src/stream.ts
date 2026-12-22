// 持つセッションのストリーム（SDKMessage）を、会話ログと同じ Item に揃える。
// assistant は API のメッセージの id を項目の id にするので、会話ログから読み直しても同じ項目に重なる。
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ContextWindow, Part } from '@durun-os/sdk/sessions';
import { contextWindowOf, reportedSizeOf, type Used, usedOf } from './contextWindow.ts';
import { type ItemBody, itemOfLine, partOf, partsOf } from './transcript.ts';

/** ストリームから分かったこと。driver がそのまま利用者へ渡す。 */
export type StreamEvent =
  | { kind: 'init'; claudeSessionId: string; model?: string; version?: string }
  /** /clear などで会話が捨てられた。この後に新しい id の init が届く。 */
  | { kind: 'reset'; trigger?: string }
  | { kind: 'item'; item: ItemBody }
  /** 自分で uuid を付けて流した発言が、ストリームに返ってきた。 */
  | { kind: 'accepted'; uuid: string }
  | { kind: 'result'; ok: boolean; error?: string }
  /** コンテキストウィンドウの使用量。value が無ければ、次の応答まで分からない。 */
  | { kind: 'contextWindow'; value?: ContextWindow }
  /** 上限の知らせ（rate_limit_event）。resetsAt は epoch ms に揃える。 */
  | { kind: 'rateLimit'; status: 'allowed' | 'allowed_warning' | 'rejected'; utilization?: number; resetsAt?: number; rateLimitType?: string }
  /** 認証の失敗。身元を聞き直す合図にする。 */
  | { kind: 'authFailed'; error: string };

// resetsAt は秒で届く。ミリ秒の値が来ても二重に掛けないよう、桁で見分ける。
const toMs = (t: number): number => (t < 1e12 ? t * 1000 : t);
const AUTH_ERRORS: readonly string[] = ['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold'];

type Message = { id: string; at: number; final: Part[]; live: Map<number, Part>; stopped: boolean };
type RawEvent = { type?: string; index?: number; message?: { id?: string }; content_block?: Record<string, unknown>; delta?: { type?: string; text?: string; thinking?: string } };

const applyDelta = (part: Part | undefined, delta: NonNullable<RawEvent['delta']>): Part | undefined => {
  if (part?.type === 'text' && delta.type === 'text_delta') return { ...part, text: part.text + (delta.text ?? '') };
  if (part?.type === 'thinking' && delta.type === 'thinking_delta') return { ...part, text: part.text + (delta.thinking ?? '') };
  return part;
};

/** API のメッセージ 1 つ分を、確定した部分と書き途中の部分から組む。 */
const bodyOf = (m: Message, draft: boolean): ItemBody => {
  const live = [...m.live.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  const parts = m.final.length >= live.length ? m.final : [...m.final, ...live.slice(m.final.length)];
  return { id: m.id, kind: 'assistant', at: m.at, parts, ...(draft ? { draft: true } : {}) };
};

export const createStreamAssembler = (now: () => number = Date.now) => {
  const messages = new Map<string, Message>();
  let current: Message | undefined;
  let used: Used | undefined;
  /** モデルごとの大きさ。ターンの終わりに届くので、次のターンでは応答のたびに使う。 */
  const sizes = new Map<string, number>();

  const messageOf = (id: string): Message => {
    let m = messages.get(id);
    if (!m) messages.set(id, (m = { id, at: now(), final: [], live: new Map(), stopped: false }));
    return m;
  };

  const onStreamEvent = (e: RawEvent): StreamEvent[] => {
    if (e.type === 'message_start' && e.message?.id) current = messageOf(e.message.id);
    if (!current) return [];
    if (e.type === 'content_block_start' && e.index !== undefined && e.content_block) current.live.set(e.index, partOf(e.content_block));
    else if (e.type === 'content_block_delta' && e.index !== undefined && e.delta) {
      const next = applyDelta(current.live.get(e.index), e.delta);
      if (next) current.live.set(e.index, next);
    } else if (e.type === 'message_stop') {
      current.stopped = true;
      return current.final.length ? [{ kind: 'item', item: bodyOf(current, false) }] : [];
    } else if (e.type !== 'content_block_start') return [];
    return [{ kind: 'item', item: bodyOf(current, true) }];
  };

  /** 大きさが分かっているときだけ知らせる。最初のターンの途中は、まだ分からないので知らせない。 */
  const windowEvents = (): StreamEvent[] => {
    const value = contextWindowOf(used, used && sizes.get(used.model));
    return value ? [{ kind: 'contextWindow', value }] : [];
  };
  /** compact と clear の後は、次の応答まで使用量が分からない。 */
  const forgetUsed = (): StreamEvent[] => {
    used = undefined;
    return [{ kind: 'contextWindow' }];
  };
  const onUsage = (message: Parameters<typeof usedOf>[0]): StreamEvent[] => {
    const next = usedOf(message);
    // ブロックごとに同じ応答が届くので、値の変わったときだけ知らせる。
    if (!next || (next.model === used?.model && next.used === used.used)) return [];
    const switched = used !== undefined && next.model !== used.model;
    used = next;
    // 別のモデルに替わって大きさが分からない間は、前のモデルの値を残さない。
    return switched && !sizes.has(next.model) ? [{ kind: 'contextWindow' }] : windowEvents();
  };
  const onModelUsage = (modelUsage: Parameters<typeof reportedSizeOf>[0]): StreamEvent[] => {
    const size = used && reportedSizeOf(modelUsage, used.model);
    if (used && size) sizes.set(used.model, size);
    return windowEvents();
  };

  /** 型の分岐だけを持つ。サブエージェントの分（parent_tool_use_id つき）は今は出さない。 */
  const push = (msg: SDKMessage): StreamEvent[] => {
    if ('parent_tool_use_id' in msg && msg.parent_tool_use_id) return [];
    if (msg.type === 'conversation_reset') return [{ kind: 'reset', ...(msg.trigger ? { trigger: msg.trigger } : {}) }, ...forgetUsed()];
    if (msg.type === 'system' && msg.subtype === 'compact_boundary') return forgetUsed();
    if (msg.type === 'system' && msg.subtype === 'init') return [{ kind: 'init', claudeSessionId: msg.session_id, model: msg.model, version: msg.claude_code_version }];
    if (msg.type === 'stream_event') return onStreamEvent(msg.event as RawEvent);
    if (msg.type === 'rate_limit_event') {
      const r = msg.rate_limit_info;
      return [{ kind: 'rateLimit', status: r.status, ...(r.utilization === undefined ? {} : { utilization: r.utilization }), ...(r.resetsAt === undefined ? {} : { resetsAt: toMs(r.resetsAt) }), ...(r.rateLimitType ? { rateLimitType: r.rateLimitType } : {}) }];
    }
    if (msg.type === 'assistant') {
      const m = messageOf(msg.message.id);
      m.final.push(...partsOf(msg.message.content as Parameters<typeof partsOf>[0]));
      const auth: StreamEvent[] = msg.error && AUTH_ERRORS.includes(msg.error) ? [{ kind: 'authFailed', error: msg.error }] : [];
      return [...auth, { kind: 'item', item: bodyOf(m, !m.stopped) }, ...onUsage(msg.message)];
    }
    if (msg.type === 'user') {
      const item = itemOfLine({ type: 'user', uuid: msg.uuid, timestamp: msg.timestamp, message: msg.message as { content?: string } });
      const replayed = 'isReplay' in msg && msg.isReplay ? msg.uuid : undefined;
      return replayed ? [{ kind: 'accepted', uuid: replayed }, { kind: 'item', item }] : [{ kind: 'item', item }];
    }
    if (msg.type === 'result') return [...finishAll(), ...onModelUsage(msg.modelUsage), { kind: 'result', ok: msg.subtype === 'success' && !msg.is_error, ...(msg.subtype === 'success' ? {} : { error: msg.subtype }) }];
    return [];
  };

  /** ターンの終わり。確定し損ねた書き途中を確定にする。 */
  const finishAll = (): StreamEvent[] => {
    const out: StreamEvent[] = [];
    for (const m of messages.values()) if (!m.stopped) out.push({ kind: 'item', item: bodyOf({ ...m, stopped: true }, false) });
    messages.clear();
    current = undefined;
    return out;
  };

  return { push };
};
