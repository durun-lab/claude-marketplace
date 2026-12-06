// 範囲 os の命令 footprint と footprint-remove。記録は footprint.ts が持ち、ここは見せ方だけを決める。
import { type Command, text } from './commands.ts';
import { describeEntry, type Footprint } from './footprint.ts';

const OS_SCOPE = 'os';

export const createFootprintCommands = (footprint: Footprint): Command[] => [
  {
    scope: OS_SCOPE,
    verb: 'footprint',
    summary: 'durun-os が環境に置いたもの（設定・フック・MCP の登録・ファイル）の一覧を返す',
    run: async () => {
      const entries = footprint.list();
      return text(entries.length ? entries.map(describeEntry).join('\n') : '環境に置いたものはありません。');
    },
  },
  {
    scope: OS_SCOPE,
    verb: 'footprint-remove',
    summary: '記録したものだけを逆順に外す。apply が true でなければ、外す予定を見せるだけで何も変えない',
    args: { apply: 'boolean、省略可。true のときだけ外す' },
    run: async (_sessionId, args) => {
      const results = await footprint.remove({ apply: args.apply === true });
      if (!results.length) return text('外すものはありません。');
      const lines = results.map((r) => `${r.outcome}: ${describeEntry(r.entry)}${r.detail ? `（${r.detail}）` : ''}`);
      return text(lines.join('\n'), results.some((r) => r.outcome === 'failed'));
    },
  },
];
