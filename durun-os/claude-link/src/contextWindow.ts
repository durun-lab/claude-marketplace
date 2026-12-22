// コンテキストウィンドウの使用量の計算。Claude Code の statusline の context_window と同じ数え方に揃える。
import type { ContextWindow } from '@durun-os/sdk/sessions';

/** API の応答の usage のうち、入力の 3 つ。 */
export type Usage = { input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };

/** モデルの id と、その応答の時点の使用量。 */
export type Used = { model: string; used: number };

const ONE_MILLION = 1_000_000;
const TWO_HUNDRED_K = 200_000;

// 公式の文書（code.claude.com/docs/en/model-config の Extended context）が、印なしで 1M と書いているモデル。
// Opus 4.6 と Sonnet 4.6 は [1m] の有無で変わり、会話ログの model には印が残らないので載せない。
const NATIVE_1M = /^claude-(?:fable-5|opus-5|opus-4-[78]|sonnet-5|haiku-5-5)(?:-\d+)*$/;

/** 使用量は入力の 3 つの和で、出力は数えない。Claude Code が自分で書く応答（<synthetic>）は 0 なので、使用量なしとして扱う。 */
export const usedOf = (message: { model?: string; usage?: Usage | null } | undefined): Used | undefined => {
  const u = message?.usage;
  const used = (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
  return message?.model && used > 0 ? { model: message.model, used } : undefined;
};

/** モデルの id だけで大きさが決まるときだけ返す。disable1m は CLAUDE_CODE_DISABLE_1M_CONTEXT が効いているか。 */
export const windowSizeOf = (model: string, disable1m = false): number | undefined => (NATIVE_1M.test(model) ? (disable1m ? TWO_HUNDRED_K : ONE_MILLION) : undefined);

/**
 * ターンの終わりに Claude Code が知らせる modelUsage から、応答したモデルの大きさを引く。
 * キーには [1m] が付きうるが応答の model には付かない。印の有無で大きさの違う行が並んだら、どちらか決められないので返さない。
 */
export const reportedSizeOf = (modelUsage: Record<string, { contextWindow?: number; canonicalModel?: string }> | undefined, model: string): number | undefined => {
  const rows = Object.entries(modelUsage ?? {}).filter(([key, row]) => key.replace(/\[1m\]$/i, '') === model || row.canonicalModel === model);
  const sizes = new Set(rows.map(([, row]) => row.contextWindow));
  const [size] = sizes;
  return sizes.size === 1 && size ? size : undefined;
};

export const contextWindowOf = (used: Used | undefined, size: number | undefined): ContextWindow | undefined => (used && size ? { used: used.used, size } : undefined);
