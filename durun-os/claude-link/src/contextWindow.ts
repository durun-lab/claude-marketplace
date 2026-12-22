// 自動 compact までの残りを出すための、使用量と、自動 compact が走る位置。どちらも動いているプロセスから取る。
// 位置は設定・環境変数・起動の引数・会話の大きさで変わり、会話ログには残らないので、会話ログからは出さない。
import type { SDKControlGetContextUsageResponse, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ContextWindow } from '@durun-os/sdk/sessions';

/** コンテキストウィンドウの使用量。value が無ければ、次に分かるまで出せない。 */
export type WindowFact = { kind: 'contextWindow'; value?: ContextWindow };

/** getContextUsage() の答えのうち、使う分。 */
export type UsageReport = Pick<SDKControlGetContextUsageResponse, 'autoCompactThreshold' | 'isAutoCompactEnabled'>;

type Usage = { input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
type Used = { model: string; tokens: number };

/** statusline と同じく入力の 3 つの和で数え、出力は数えない。Claude Code が自分で書く応答（<synthetic>）は 0 なので除く。 */
export const usedOf = (message: { model?: string; usage?: Usage | null }): Used | undefined => {
  const u = message.usage;
  const tokens = (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
  return message.model && tokens > 0 ? { model: message.model, tokens } : undefined;
};

/** 自動 compact が走る位置。自動 compact を切っていれば位置が無いので undefined。 */
export const compactPointOf = (r: UsageReport): number | undefined => (r.isAutoCompactEnabled && r.autoCompactThreshold && r.autoCompactThreshold > 0 ? r.autoCompactThreshold : undefined);

/**
 * ストリームから使用量を拾い、位置をプロセスに尋ねて、揃ったら知らせる。
 * 位置は会話の途中でも変わるので、ターンの終わりごとに尋ね直す。compact・clear・モデルの切り替えの後は、次の応答で尋ねるまで値を消す。
 */
export const createWindowTracker = (ask: () => Promise<UsageReport> | undefined, emit: (f: WindowFact) => void) => {
  let used: Used | undefined;
  let size: number | undefined;
  let shown: ContextWindow | undefined;
  /** 最後に尋ねた番号。これより古い答えは、値を消した後に届いたものなので捨てる。 */
  let asked = 0;

  const publish = (): void => {
    const value = used && size ? { used: used.tokens, size } : undefined;
    if (value?.used === shown?.used && value?.size === shown?.size) return;
    shown = value;
    emit({ kind: 'contextWindow', ...(value ? { value } : {}) });
  };
  const forget = (): void => {
    asked++;
    used = undefined;
    size = undefined;
    publish();
  };
  const refresh = (): void => {
    const mine = ++asked;
    ask()?.then(
      (r) => {
        if (mine !== asked) return;
        size = compactPointOf(r);
        publish();
      },
      () => undefined,
    );
  };
  const onResponse = (next: Used): void => {
    // ブロックごとに同じ応答が届く。
    if (next.model === used?.model && next.tokens === used.tokens) return;
    if (used && next.model !== used.model) forget();
    used = next;
    if (size === undefined) refresh();
    else publish();
  };

  return {
    push: (msg: SDKMessage): void => {
      if ('parent_tool_use_id' in msg && msg.parent_tool_use_id) return;
      if (msg.type === 'conversation_reset' || (msg.type === 'system' && msg.subtype === 'compact_boundary')) return forget();
      if (msg.type === 'result') return used ? refresh() : undefined;
      const next = msg.type === 'assistant' ? usedOf(msg.message) : undefined;
      if (next) onResponse(next);
    },
    /** プロセスが止まった後に届く答えを捨てる。 */
    stop: (): void => void asked++,
  };
};
