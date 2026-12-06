// フックに関する事実を DriverEvent の形に揃える。コールバックの口と、ストリームの hook_response と compact_boundary を受ける。
import type { HookCallbackMatcher, HookEvent as SdkHookEvent, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/** 来るはずの数と照らす種類。設計書「欠落の検知」の 5 組が使う分。 */
export const COUNTED_HOOKS: readonly SdkHookEvent[] = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'PreCompact', 'PostCompact'];

export type HookFact =
  | { kind: 'hook'; name: string; at: number; from: 'callback'; payload: Record<string, unknown> }
  | { kind: 'hook'; name: string; at: number; from: 'stream'; payload: { phase: 'started' | 'response'; hookId: string; hookName: string; outcome?: 'success' | 'error' | 'cancelled'; exitCode?: number; stderr?: string } }
  | { kind: 'compact' };

/** SDK のコールバック。受けるだけで、返すのは空の出力。サブエージェントのものは payload.agentId で分ける。 */
export const callbackHooks = (emit: (e: HookFact) => void, now: () => number = Date.now): Partial<Record<SdkHookEvent, HookCallbackMatcher[]>> => {
  const out: Partial<Record<SdkHookEvent, HookCallbackMatcher[]>> = {};
  for (const name of COUNTED_HOOKS) {
    out[name] = [
      {
        hooks: [
          async (input) => {
            const agentId = (input as { agent_id?: string }).agent_id;
            emit({ kind: 'hook', name, at: now(), from: 'callback', payload: { ...input, ...(agentId ? { agentId } : {}) } });
            return {};
          },
        ],
      },
    ];
  }
  return out;
};

/** ストリームの利用者のフック（hook_started・hook_response）と compact_boundary。ほかは undefined。 */
export const factOfMessage = (msg: SDKMessage, now: () => number = Date.now): HookFact | undefined => {
  if (msg.type !== 'system') return undefined;
  if (msg.subtype === 'compact_boundary') return { kind: 'compact' };
  if (msg.subtype === 'hook_started') return { kind: 'hook', name: msg.hook_event, at: now(), from: 'stream', payload: { phase: 'started', hookId: msg.hook_id, hookName: msg.hook_name } };
  if (msg.subtype === 'hook_response') {
    const stderr = msg.stderr?.trim();
    return { kind: 'hook', name: msg.hook_event, at: now(), from: 'stream', payload: { phase: 'response', hookId: msg.hook_id, hookName: msg.hook_name, outcome: msg.outcome, ...(msg.exit_code === undefined ? {} : { exitCode: msg.exit_code }), ...(stderr ? { stderr } : {}) } };
  }
  return undefined;
};
