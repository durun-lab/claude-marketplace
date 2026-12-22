// 会話の id の列と枝を動かす操作（compact、clear、fork、rewind）と、利用者の付けた情報。
// fork と rewind は会話ログの行の uuid を Claude Code に渡すので、項目の id から行を引いてから呼ぶ。
import type { Driver } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import { type ItemPoint, locateItem } from '@durun-os/claude-link/transcript';
import type { Conversation, ItemId } from '@durun-os/sdk/sessions';
import { type ConversationRow, type ConversationStore, TITLE_LABEL } from './conversationStore.ts';
import { type ConversationsControl, NotFound, Refused } from './conversationsControl.ts';
import { type History, pendingLeaf, transcriptOf } from './conversationsRead.ts';

const FORK_MARK = '（分岐）';
const NOT_HERE = 'その項目は今の会話にありません（clear より前か、別の枝です）';
const FILES_BEFORE_FORK = '分岐より前の時点には、ファイルを戻せません。分岐した会話はファイルの変更の履歴を持ちません';

type Deps = { store: ConversationStore; platform: PlatformEnv; driver: Driver; history: History; control: ConversationsControl; contextOf: (conversation: string) => string | undefined; accountOf: (conversation: string) => string; now?: () => number };

export type RewindOptions = { to: ItemId; files: boolean; as: 'inPlace' | 'fork' };

export const createConversationOps = (deps: Deps) => {
  const { store, platform, control } = deps;
  const now = deps.now ?? Date.now;

  const rowOf = (id: string): ConversationRow => {
    const row = store.get(id);
    if (!row) throw new NotFound(id);
    return row;
  };

  /** 今の枝の上で項目を引く。その場の rewind の後で続きがまだ無ければ、戻った先までの枝で引く。 */
  const locate = (row: ConversationRow, item?: string): Promise<ItemPoint | undefined> => locateItem(transcriptOf(store, platform, row), item, pendingLeaf(store, row));

  /** 元の会話ログを upTo の行まで写して新しい会話にする。起動しないので stopped で一覧に出る。題名には分かれたことを足し、情報とアカウントは写す。 */
  const branch = async (row: ConversationRow, kind: 'fork' | 'rewind', at: ItemId, upTo: string): Promise<Conversation> => {
    // ファイルを戻すために起こしている間などに、身元の違いが届くことがある。
    control.requireCan(row.id, 'fork');
    const title = row.title.endsWith(FORK_MARK) ? row.title : `${row.title}${FORK_MARK}`;
    const claudeSessionId = await deps.driver.fork(row.claudeSessionId, { upTo, title });
    // 分かれた会話は同じ仕事の別の案なので、元と同じコンテキストに入れる。
    const context = deps.contextOf(row.id);
    // 付けた題名を写すと、分かれたことを足した題名が隠れる。
    const { [TITLE_LABEL]: _title, ...labels } = row.labels;
    const id = control.insert({ claudeSessionId, cwd: row.cwd, title, labels, startedBy: kind, extrasFrom: row.id, account: { id: deps.accountOf(row.id), by: 'fork' }, ...(context ? { context } : {}) });
    // fork 先の行は uuid が振り直されるので、分かれ目は fork 先の最後の行の uuid でも覚える。
    const leaf = (await locateItem(transcriptOf(store, platform, rowOf(id))))?.last;
    store.setOrigin({ conversation: id, source: row.id, at, kind, sourceSession: row.claudeSessionId, sourcePoint: upTo, ...(leaf ? { leaf } : {}) });
    control.publish(id);
    return control.conversation(id);
  };

  /** fork した会話は undo の履歴を持たない。写してきた行（fork 先の最後の行の祖先）へのファイルの rewind は断る。 */
  const filesRefusal = async (row: ConversationRow, to: ItemPoint): Promise<string | undefined> => {
    const origin = store.origin(row.id);
    // 引き継いだ会話は会話ログを写していないので、どの発言も自分のチェックポイントを持つ。
    if (!origin || origin.kind === 'handover') return undefined;
    if (!origin.leaf) return FILES_BEFORE_FORK;
    const copied = await locateItem(transcriptOf(store, platform, row), to.item, origin.leaf);
    return copied ? FILES_BEFORE_FORK : undefined;
  };

  /** ファイルを戻すのは元のプロセスのチェックポイントからなので、止まっていれば起こし、自分で起こしたなら戻した後に止める。 */
  const rewindFiles = async (row: ConversationRow, to: ItemPoint): Promise<void> => {
    const wasRunning = control.isRunning(row.id);
    const result = await control.ensureRunning(row.id).rewindFiles(to.item);
    if (!wasRunning) control.stopProcess(row.id);
    if (!result.ok) throw new Refused(result.error ? `ファイルを戻せませんでした: ${result.error}` : 'ファイルを戻せませんでした');
  };

  const rewindTo = async (id: string, opts: RewindOptions): Promise<Conversation> => {
    control.requireCan(id, 'rewind');
    if (opts.as === 'fork') control.requireCan(id, 'fork');
    const row = rowOf(id);
    const to = await locate(row, opts.to);
    if (!to) throw new Refused(NOT_HERE);
    if (to.kind !== 'user') throw new Refused('戻れるのは発言の時点だけです');
    const refusal = opts.files ? await filesRefusal(row, to) : undefined;
    if (refusal) throw new Refused(refusal);
    if (!to.before) throw new Refused('最初の発言より前には戻せません');
    if (opts.files) await rewindFiles(row, to);
    if (opts.as === 'fork') return branch(row, 'rewind', to.item, to.before);
    control.stopProcess(id);
    store.setRewind({ conversation: id, claudeSessionId: row.claudeSessionId, at: to.before });
    await deps.history.reload(id);
    control.publish(id);
    return control.conversation(id);
  };

  /** 送信の結果を返さない操作なので、その場の失敗は理由つきで断る。 */
  const run = (id: string, name: 'compact' | 'clear', args?: string): void => {
    control.requireCan(id, name);
    const d = control.command(id, name, args);
    if (d.state === 'failed') throw new Refused(d.reason ?? '送れませんでした');
  };

  return {
    compact: (id: string, instructions?: string): void => run(id, 'compact', instructions),
    /** 新しい id は、ストリームの conversation_reset と init で受けて列に足す（followSession）。 */
    clear: (id: string): void => run(id, 'clear'),
    /** at を省くと、今の枝の最後の項目までを写す。 */
    fork: async (id: string, opts: { at?: ItemId } = {}): Promise<Conversation> => {
      control.requireCan(id, 'fork');
      const row = rowOf(id);
      const point = await locate(row, opts.at);
      if (!point) throw new Refused(opts.at ? NOT_HERE : 'まだ会話がありません');
      return branch(row, 'fork', point.item, point.last);
    },
    /**
     * to は戻る先の発言。Claude Code の /rewind と同じく、その発言の直前までを残し、ファイルはその発言を送った時点に戻す。
     * その場なら、次の起動で resumeSessionAt に直前の行を渡す。続きが書かれるまでは、その行を葉として履歴を読む。
     * ファイルを戻すのに claude を起こすことがあるので、端末への受け渡しなどとは 1 つずつ走らせる。
     */
    rewind: (id: string, opts: RewindOptions): Promise<Conversation> => control.exclusive(id, () => rewindTo(id, opts)),
    /** value を省くと消す。キーは「アプリの id.名前」。 */
    label: (id: string, key: string, value: string | undefined): void => {
      const labels = { ...rowOf(id).labels };
      if (value === undefined) delete labels[key];
      else labels[key] = value;
      store.setLabels(id, labels);
      store.touch(id, { updatedAt: now() });
      control.publish(id);
    },
  };
};

export type ConversationOps = ReturnType<typeof createConversationOps>;
