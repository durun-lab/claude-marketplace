// MCP のツールは durun-os 1 つ。命令は「durun-os <範囲> <操作>」の 2 段で、範囲はアプリの id か os。
// git や gh、kubectl と同じく、名詞（範囲）の下に動詞（操作）を置き、help で下の段を一覧する。

import type { HostReply } from './protocol.ts';

type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type ToolResult = { content: ToolContent[]; isError?: boolean };

/**
 * 命令の呼び手。sessionId は Claude Code の session id で、ペインの貸し先の照合に使う。
 * conversation は durun-os が起動した会話のときだけ入り、MCP の URL に入れた会話の id で決まる。
 */
export type Caller = { sessionId: string; conversation?: string };

export type Command = {
  /** 範囲。アプリの id か、OS 全体の命令なら os。 */
  scope: string;
  /** 操作。動詞で書く。 */
  verb: string;
  summary: string;
  /** 引数の名前と説明。help に出す。 */
  args?: Record<string, string>;
  run: (caller: Caller, args: Record<string, unknown>) => Promise<ToolResult>;
};

const NAME = /^[a-z][a-z0-9-]*$/;
const HELP = 'help';

export const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

/** ホストの答えをツールの結果にする。 */
export const replyToResult = (reply: HostReply): ToolResult => {
  if (reply.error) return text(reply.error, true);
  const content: ToolContent[] = [];
  if (reply.text) content.push({ type: 'text', text: reply.text });
  if (reply.image) content.push({ type: 'image', data: reply.image, mimeType: 'image/png' });
  return content.length ? { content } : text('ok');
};

/** 範囲と操作の名前の決まり。小文字とハイフンだけで、操作の help は予約。 */
export const validName = (scope: string, verb: string): boolean => NAME.test(scope) && NAME.test(verb) && verb !== HELP;

/** 命令の文字列を段に分ける。先頭の durun-os は書いても書かなくてもよい。 */
export const parseCommand = (command: string): string[] => {
  const parts = command.trim().split(/\s+/).filter(Boolean);
  return parts[0] === 'durun-os' ? parts.slice(1) : parts;
};

const usage = (c: Command): string => {
  const args = Object.entries(c.args ?? {}).map(([k, v]) => `    ${k}: ${v}`);
  return [`  durun-os ${c.scope} ${c.verb} — ${c.summary}`, ...args].join('\n');
};

/** 命令の表。アプリの命令はホストがつないでいる間だけあるので、表は呼ぶたびに source から読む。 */
export const createRegistry = (source: Command[] | (() => Command[])) => {
  const list = typeof source === 'function' ? source : () => source;
  for (const c of list()) if (!validName(c.scope, c.verb)) throw new Error(`命令の名前が決まりに合わない: ${c.scope} ${c.verb}`);

  const help = (scope?: string): ToolResult => {
    const commands = list();
    const scopes = [...new Set(commands.map((c) => c.scope))];
    if (!scope) {
      const lines = scopes.map((s) => `  durun-os ${s} …（${commands.filter((c) => c.scope === s).length} 個の操作）`);
      return text(['durun-os <範囲> <操作> で呼ぶ。範囲ごとの操作は durun-os <範囲> help で読む。', ...lines].join('\n'));
    }
    const mine = commands.filter((c) => c.scope === scope);
    return mine.length ? text(mine.map(usage).join('\n')) : text(`範囲 ${scope} はありません。durun-os help で一覧を読んでください。`, true);
  };

  return {
    run: async (caller: Caller, command: string, args: Record<string, unknown>): Promise<ToolResult> => {
      const [scope, verb, ...rest] = parseCommand(command);
      if (!scope || scope === HELP) return help();
      if (!verb || verb === HELP) return help(scope);
      if (rest.length) return text(`命令は durun-os <範囲> <操作> の 2 段です。引数は args に渡してください: ${rest.join(' ')}`, true);
      const found = list().find((c) => c.scope === scope && c.verb === verb);
      if (!found) return text(`durun-os ${scope} ${verb} はありません。durun-os ${scope} help で一覧を読んでください。`, true);
      return found.run(caller, args);
    },
  };
};

export const DURUN_OS_TOOL = {
  name: 'durun-os',
  description: 'durun-os（人間とエージェントが使うデスクトップ環境）を操作する。command に「<範囲> <操作>」を書き、引数は args に渡す。範囲はアプリの id か os。何ができるかは command: "help"、範囲ごとの操作は "<範囲> help" で読む。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '例: "help"、"browser help"、"browser snapshot"' },
      args: { type: 'object', description: '操作の引数。help に書いてある名前で渡す。' },
    },
    required: ['command'],
  },
};
