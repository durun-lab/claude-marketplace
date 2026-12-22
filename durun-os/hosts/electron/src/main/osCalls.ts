// エージェントが MCP で呼ぶ、範囲 os の問いと操作。木の権威はメインなので、してよい操作かもここで木を見て決める。
import type { HostReply, OpenCall, OsActor, OsCall } from '@durun-os/server/protocol';
import { closeProblem, openProblem } from '@durun-os/system/agentWindows';
import { describeWindows } from '@durun-os/system/describe';
import { activeWorkspace, frontLeaves, leavesOf, parentOf } from '@durun-os/system/layout';
import type { ConfirmAnswer, LayoutAction, LayoutDoc } from '@durun-os/system/types';

type Deps = {
  doc: () => LayoutDoc;
  apply: (a: LayoutAction) => void;
  /** 人間に確かめる。late は、待つ間に答えが無かった。 */
  ask: (text: string) => Promise<ConfirmAnswer | 'late'>;
  /** 会話の題名。確認の文に、どの会話の頼みかを出す。 */
  titleOf: (conversation: string) => string | undefined;
};

const REFUSED: Record<Exclude<ConfirmAnswer | 'late', 'yes'>, string> = {
  no: '人間が断りました。',
  busy: 'ほかの確認が出ているか、画面がまだ開いていないので、人間に確かめられませんでした。',
  late: '人間の答えがありませんでした。切り替えずに作業を続けてください。',
};

/** 開いた葉がすぐ見えるとは限らないときに添える説明。エージェントが「見てください」と言う前に分かるようにする。 */
const whereabouts = (doc: LayoutDoc, id: string, behind?: boolean): string => {
  if (!frontLeaves(doc).includes(id)) return '最小化した窓か裏のタブの中なので、今は見えていません。';
  return behind && parentOf(doc, id)?.layout === 'free' ? '会話の窓が今のデスクトップに無いので、人間の窓の奥に置きました。人間はタスクバーから出せます。' : '';
};

export const createOsCalls = (d: Deps) => {
  const open = (c: OpenCall): HostReply => {
    const why = openProblem(c.intent.type);
    if (why) return { error: why };
    const before = new Set(leavesOf(d.doc()));
    d.apply({ type: 'openIntent', intent: c.intent, ...(c.by ? { by: c.by } : {}), ...(c.behind ? { behind: true } : {}) });
    const id = leavesOf(d.doc()).find((l) => !before.has(l));
    if (!id) return { error: '葉を置く場所がありませんでした。' };
    return { text: `葉 ${id} を開きました。${whereabouts(d.doc(), id, c.behind)}` };
  };

  const close = (leaf: string, actor: OsActor): HostReply => {
    const why = closeProblem(d.doc(), leaf, actor);
    if (why) return { error: why };
    d.apply({ type: 'close', node: leaf });
    return { text: `葉 ${leaf} を閉じました。` };
  };

  const switchDesktop = async (id: string, actor: OsActor): Promise<HostReply> => {
    const find = () => d.doc().workspaces.find((w) => w.id === id);
    const shown = (): boolean => activeWorkspace(d.doc()).id === id;
    const ws = find();
    if (!ws) return { error: `デスクトップ ${id} はありません。durun-os os windows で id を読んでください。` };
    if (shown()) return { text: `「${ws.name}」はもう出ています。` };
    const answer = await d.ask(`会話「${d.titleOf(actor.conversation) ?? '無題'}」の頼み: 「${ws.name}」へ切り替える`);
    if (answer !== 'yes') return { error: REFUSED[answer] };
    // 答えを待つ間に、人間がデスクトップを消していることがある。
    if (!find()) return { error: `「${ws.name}」は、確かめている間に無くなりました。` };
    d.apply({ type: 'ws/switch', id });
    return { text: `「${ws.name}」へ切り替えました。` };
  };

  return async (c: OsCall | OpenCall): Promise<HostReply> => {
    if (c.type === 'open') return open(c);
    if (c.method === 'close') return close(c.leaf, c.actor);
    if (c.method === 'switch-desktop') return switchDesktop(c.desktop, c.actor);
    return { text: JSON.stringify(describeWindows(d.doc()), null, 2) };
  };
};
