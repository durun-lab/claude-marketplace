// スラッシュコマンドの一覧を、sdk の Command の形に揃える。スキルも Claude Code の一覧では同じ並びに入る。
import type { SDKMessage, SlashCommand } from '@anthropic-ai/claude-agent-sdk';
import type { Command } from '@durun-os/sdk/sessions';

/** 会話で使えるコマンドの全部。届くたびに前の一覧を置き換える。 */
export type CommandsFact = { kind: 'commands'; commands: Command[] };

export const commandsFact = (list: SlashCommand[]): CommandsFact => ({
  kind: 'commands',
  commands: list.map((c) => ({ name: c.name, description: c.description, ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}), ...(c.aliases?.length ? { aliases: c.aliases } : {}) })),
});

/** 作業の途中でスキルが見つかると、一覧の全部が commands_changed で届く。 */
export const commandsOfMessage = (msg: SDKMessage): CommandsFact | undefined => (msg.type === 'system' && msg.subtype === 'commands_changed' ? commandsFact(msg.commands) : undefined);
