// アプリのマニフェストの commands を、durun-os <アプリの id> <操作> の命令にする。範囲 os の命令もここに置く。
// 表の持ち主はホストで、サーバーは写しを持つ。ホストが切れたら写しを捨て、つなぎ直したときに送り直してもらう。
import { type Command, replyToResult, text, validName } from './commands.ts';
import { callHost, onHostClosed } from './hostLink.ts';
import type { AppCommands, CommandSpec } from './protocol.ts';

export const OS_SCOPE = 'os';

let apps: AppCommands[] = [];
onHostClosed(() => {
  apps = [];
});

const ARG_TYPES = new Set(['number', 'string', 'boolean']);
const isArg = (a: unknown): a is CommandSpec['args'][number] => {
  const v = a as CommandSpec['args'][number];
  return typeof v?.name === 'string' && ARG_TYPES.has(v.type);
};
const isSpec = (c: unknown): c is CommandSpec => {
  const v = c as CommandSpec;
  return typeof v?.id === 'string' && typeof v.title === 'string' && Array.isArray(v.args) && v.args.every(isArg);
};

/** ホストが、画面に載せたアプリを丸ごと送ってくる。範囲 os と名前の決まりに合わないものは落とす。 */
export const setAppCommands = (body: unknown): void => {
  const list = (body as { apps?: unknown })?.apps;
  apps = (Array.isArray(list) ? list : [])
    .filter((a): a is AppCommands => typeof (a as AppCommands)?.id === 'string' && typeof (a as AppCommands).title === 'string' && (a as AppCommands).id !== OS_SCOPE)
    .map((a) => ({ id: a.id, title: a.title, commands: (Array.isArray(a.commands) ? a.commands : []).filter((c) => isSpec(c) && validName(a.id, c.id)) }));
};

/** help に出す引数の説明。型と、取りうる値。 */
export const describeArg = (a: CommandSpec['args'][number]): string => {
  const notes = [a.type, a.enum ? `${a.enum.join('・')} のどれか` : '', a.range ? `${a.range[0]}〜${a.range[1]}` : '', a.optional ? '省略可' : ''].filter(Boolean);
  return notes.join('、');
};

const toCommand = (app: AppCommands, c: CommandSpec): Command => ({
  scope: app.id,
  verb: c.id,
  summary: c.confirm ? `${c.title}（人間の確認が要るため、エージェントからは呼べない）` : c.title,
  args: Object.fromEntries(c.args.map((a) => [a.name, describeArg(a)])),
  run: async (caller, args) => replyToResult(await callHost({ type: 'command', sessionId: caller.sessionId, command: `${app.id}.${c.id}`, args })),
});

/** いまホストに載っているアプリの id。 */
export const hostApps = (): string[] => apps.map((a) => a.id);

/** いまホストに載っているアプリの命令。 */
export const appCommands = (): Command[] => apps.flatMap((a) => (a.commands ?? []).map((c) => toCommand(a, c)));

/** 範囲 os の読む命令。窓を動かす命令は osCommands.ts。窓の様子はホストのメインが持つ木から答える。 */
export const OS_COMMANDS: Command[] = [
  {
    scope: OS_SCOPE,
    verb: 'apps',
    summary: '画面に載っているアプリと、それぞれの命令の数を返す',
    run: async () => {
      if (!apps.length) return text('ネイティブ版が動いていないか、まだアプリの一覧を送ってきていません。', true);
      return text(apps.map((a) => `${a.id}（${a.title}）: ${a.commands?.length ?? 0} 個の操作`).join('\n'));
    },
  },
  {
    scope: OS_SCOPE,
    verb: 'windows',
    summary: 'デスクトップと外へ出した窓ごとに、開いている窓（葉）の id・アプリ・開いているもの・属するコンテキスト・開いた会話（by。人間が開いた窓には無い）を JSON で返す',
    run: async (caller) => replyToResult(await callHost({ type: 'os', sessionId: caller.sessionId, method: 'windows' })),
  },
];
