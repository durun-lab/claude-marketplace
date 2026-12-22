// 会話の引き継ぎ。前の会話を止め、同じコンテキストに次の会話を立てて、担当と届いていない発言を付け替える（docs/context.md の「引き継ぎ」）。
// 起動と停止は conversationsControl に頼み、ここは切り替えの順番と、次の会話へ渡す最初の発言だけを決める。
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Context, Handover } from '@durun-os/sdk/contexts';
import type { Sender } from '@durun-os/sdk/sessions';
import type { Accounts } from './accounts.ts';
import type { Command } from './commands.ts';
import { CONTEXT_SCOPE, str, write } from './contextCommands.ts';
import type { Contexts } from './contexts.ts';
import { type Look, nameOf, READ_MORE, summarize, summaryText } from './contextSummary.ts';
import { BadAccount, type ConversationsControl, type HandoverFlow, NotFound, Refused } from './conversationsControl.ts';
import { handedOver, type History, unverified } from './conversationsRead.ts';
import type { ConversationRow, ConversationStore, DeliveryRow } from './conversationStore.ts';
import { HANDOVER_MESSAGE, isLost } from './deliveryQueue.ts';

/** 引き継ぎ書を待つ上限。書き終えればその時点で切り替えるので、応答が返らないときだけ使う。 */
const NOTE_WAIT_MS = 180_000;
/** 引き継ぎ書を頼む発言と、次の会話への最初の発言の送り手。 */
const DURUN_OS: Sender = { kind: 'app', id: CONTEXT_SCOPE };
/** 前のコンテキストウィンドウに向けた操作。次の会話で動かすと、渡したばかりの中身を消す。 */
const FOR_OLD_WINDOW = /^\/(clear|compact)\b/;
const STOPPED = '引き継ぎで会話を止めました';

const ASK_NOTE = [
  '[durun-os] 人間が、この会話の仕事を新しい会話へ引き継ぎます。作業の続きはせず、durun-os ツールを command "context handover" で 1 回だけ呼び、args の note に引き継ぎ書を渡してください。呼んだら、短く答えてターンを終えてください。',
  '引き継ぎ書には、今の状況（済んだこと、途中のこと、変更したファイルとブランチ、分かったこと）と、次の一手を書いてください。次の会話は、この会話の履歴を持たずに始まります。',
  '資料、タスク、決めたこと、メモは次の会話も読めるので、書き写さなくてかまいません。',
].join('\n');

type Control = Pick<ConversationsControl, 'send' | 'deliveryOf' | 'isBusy' | 'isRunning' | 'isMoving' | 'holdReason' | 'stopOwned' | 'verify' | 'settle' | 'wake' | 'flush' | 'publish'>;
type Deps = {
  store: ConversationStore;
  contexts: Pick<Contexts, 'handOver' | 'latestOf' | 'contextOf' | 'read'>;
  accounts: Pick<Accounts, 'accountOf' | 'assign' | 'launchEnv'>;
  history: Pick<History, 'page' | 'reload' | 'apply'>;
  control: Control;
  look: Look;
  noteMs?: number;
  now?: () => number;
  newId?: () => string;
};

/** 引き継ぎの途中の会話。asked は引き継ぎ書を頼んだ送信の clientId。 */
type Pending = { startedBy: Sender; note?: string; asked?: string; wasRunning: boolean; switching?: true; timer?: NodeJS.Timeout; done?: { resolve: (h: Handover) => void; reject: (e: Error) => void } };

/** 次の会話の最初の発言。Claude Code が発言の頭から題名を作るので、前の会話の題名を先に置く。 */
const firstMessage = (c: Context, look: Look, h: { from: string; to: string; title: string; note?: string }): string =>
  [
    `「${h.title}」の続きです。前の会話から仕事を引き継いだので、続きを進めてください。`,
    '',
    ...(h.note ? ['引き継ぎ書:', h.note] : ['引き継ぎ書はありません（前の会話が書けませんでした）。前の会話の最後の発言を読んでから始めてください。']),
    '',
    '---',
    '[durun-os] この発言は durun-os が組み立てました。引き継ぎ書は、人間ではなく前の会話が書いたものです。',
    summaryText(summarize(c, look, h.to)),
    `前の会話: ${nameOf(h.title, h.from)}。止めてあり、発言は送れません。前の会話が担当していたタスクと外の参照は、あなたの担当になりました。`,
    `${READ_MORE}前の会話の発言は、context history の conversation に ${h.from} を渡すと読めます。`,
  ].join('\n');

export const createContextHandover = (deps: Deps) => {
  const { store, contexts, accounts, control, look } = deps;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const pendings = new Map<string, Pending>();
  let closed = false;

  const rowOf = (id: string): ConversationRow => {
    const row = store.get(id);
    if (!row) throw new NotFound(id);
    return row;
  };

  /** 次の会話を起動できない理由は、前の会話を止める前に確かめる。 */
  const checkLaunch = (id: string): void => {
    const { cwd } = rowOf(id);
    if (!existsSync(cwd)) throw new Refused(`作業フォルダ ${cwd} がありません`);
    const env = accounts.launchEnv(accounts.accountOf(id));
    if ('error' in env) throw new BadAccount(env.error);
  };

  /** 止めていた発言は次の会話へ移るとすぐ流れるので、人間が身元を確かめるまで引き継がない。 */
  const checkIdentity = (id: string): void => {
    if (store.mismatch(id)) throw new Refused(unverified('引き継げます'));
  };

  /** 前の会話に届いていない発言を、次の会話の列へ移す。流したまま会話ログに載らなかったものも、読まれていないので移す。 */
  const moveDeliveries = (from: string, to: string): void => {
    // 引き継いだ前の会話は要対応に数えないので、人間が片付けるはずの失敗も次の会話へ付け替える。引き継ぎ書を頼んだ発言など durun-os の発言は、前の会話だけに宛てたもの。
    for (const d of store.deliveries({ conversation: from, settled: true })) {
      if (isLost(d) && d.sender.kind !== 'app' && !FOR_OLD_WINDOW.test(d.text)) store.reassignDelivery(d.clientId, to);
    }
    for (const d of store.deliveries({ conversation: from, settled: false })) {
      if (d.state === 'accepted') continue;
      if (FOR_OLD_WINDOW.test(d.text)) store.setDelivery(d.clientId, 'failed', STOPPED);
      else store.moveDelivery(d.clientId, to);
    }
  };

  /** 会話の行、付け替え、記録、最初の発言を 1 つの取引で書く。途中で落ちても半分だけ済まず、書いた後なら起こし直しで最初の発言が流れる。 */
  const commit = (from: string, p: Pending, lastItem: string): Handover => {
    const prev = rowOf(from);
    const to = newId();
    const at = now();
    // アカウントの表は別のファイルで、同じ取引に入らない。先に書けば、取引が失敗しても使われない行が残るだけで済む。
    accounts.assign(to, accounts.accountOf(from), 'handover');
    return contexts.handOver({ from, to, startedBy: p.startedBy, ...(p.note ? { note: p.note } : {}) }, () => {
      const claudeSessionId = newId();
      store.insert({ id: to, claudeSessionId, cwd: prev.cwd, title: prev.title, createdAt: at, updatedAt: at, labels: prev.labels });
      store.setLaunch(to, store.launch(from));
      store.addSegment({ conversation: to, claudeSessionId, startedBy: 'handover', startedAt: at });
      store.setOrigin({ conversation: to, source: from, at: lastItem, kind: 'handover', sourceSession: prev.claudeSessionId });
      const context = contexts.read(contexts.contextOf(to) ?? '');
      if (!context) throw new Error('コンテキストがありません');
      const text = firstMessage(context, look, { from, to, title: prev.title, ...(p.note ? { note: p.note } : {}) });
      const first: DeliveryRow = { clientId: `${HANDOVER_MESSAGE}${to}`, uuid: newId(), conversation: to, text, sender: DURUN_OS, state: 'queued', createdAt: at };
      store.putDelivery(first);
      moveDeliveries(from, to);
    });
  };

  /**
   * 前の会話を使える状態に戻す。会話が自分で始めたときは、理由を伝えて仕事を続けさせる。
   * stop は止めたか。timeout なら止まりかけのプロセスに発言を渡しても失うので、履歴に理由だけを残し、次の送信で起こす。
   */
  const restore = async (id: string, p: Pending, stop: 'no' | 'timeout' | 'done', reason: string): Promise<void> => {
    if (stop === 'timeout') {
      deps.history.apply(id, { id: newId(), kind: 'notice', at: now(), parts: [{ type: 'text', text: `引き継げませんでした: ${reason}` }] });
      return control.publish(id);
    }
    if (stop === 'done') await control.settle(id, reason);
    if (p.wasRunning || control.isRunning(id)) control.wake(id);
    if (p.startedBy.kind === 'agent') control.send(id, { clientId: newId(), text: `[durun-os] 引き継げませんでした（${reason}）。この会話で仕事を続けてください。` }, DURUN_OS);
    control.flush(id);
    control.publish(id);
  };

  /** 前の会話を止め、次の会話へ切り替える。止まり終えるのを待ってから次を立て、同じ仕事の書き手が 2 つ並ぶ時間を作らない。 */
  const go = async (id: string): Promise<void> => {
    const p = pendings.get(id);
    if (!p || p.switching || closed) return;
    p.switching = true;
    clearTimeout(p.timer);
    let stop: 'no' | 'timeout' | 'done' = 'no';
    try {
      checkIdentity(id);
      checkLaunch(id);
      stop = (await control.stopOwned(id)) ? 'done' : 'timeout';
      if (closed) return;
      if (stop === 'timeout') throw new Refused('前の会話のプロセスが止まり終えませんでした');
      await control.verify(id);
      // 頼んだ発言は前の会話に宛てたものなので、届かなくても次の会話へは移さない。
      if (p.asked && store.delivery(p.asked)?.state !== 'recorded') store.setDelivery(p.asked, 'failed', STOPPED);
      // 待たせていた発言は送った時点で手元の履歴に載っているので、会話ログにあるものだけに戻す。
      await deps.history.reload(id).catch(() => undefined);
      const last = (await deps.history.page(id, { limit: 1 }).catch(() => undefined))?.items.at(-1)?.id ?? '';
      if (closed) return;
      // 止まり終えるまでの間にも、身元の知らせは届く。
      checkIdentity(id);
      const h = commit(id, p, last);
      pendings.delete(id);
      control.publish(h.to);
      control.publish(id);
      control.flush(h.to);
      p.done?.resolve(h);
    } catch (e) {
      pendings.delete(id);
      const error = e instanceof Error ? e : new Error(String(e));
      if (!closed) await restore(id, p, stop, error.message).catch(() => undefined);
      p.done?.reject(error);
    }
  };

  return {
    pending: (id: string): boolean => pendings.has(id),
    turnEnded: (id: string): void => void go(id),

    /** 人間が始める。note を省くと、前の会話に引き継ぎ書を書かせる。書けなければ、無しで渡す。 */
    begin: async (id: string, opts: { note?: string } = {}): Promise<Handover> => {
      const c = look.conversationOf(id);
      if (!c) throw new NotFound(id);
      const can = c.can.handover;
      if (can !== true) throw new Refused(can.no);
      if (control.isMoving(id)) throw new Refused('引き取りか端末への受け渡しの途中です');
      checkLaunch(id);
      const p: Pending = { startedBy: { kind: 'human' }, wasRunning: control.isRunning(id), ...(opts.note ? { note: opts.note } : {}) };
      const done = new Promise<Handover>((resolve, reject) => {
        p.done = { resolve, reject };
      });
      // 発言を流せない会話（使用量の上限など）に頼んでも、書かれるのは上限が戻った後になる。
      if (!opts.note && !control.holdReason(id)) {
        p.asked = newId();
        control.send(id, { clientId: p.asked, text: ASK_NOTE }, DURUN_OS);
      }
      pendings.set(id, p);
      control.publish(id);
      if (p.asked && control.deliveryOf(p.asked)?.state !== 'failed') p.timer = setTimeout(() => void go(id), deps.noteMs ?? NOTE_WAIT_MS);
      else void go(id);
      return done;
    },

    /** 会話が自分で始める。ターンの途中に呼ばれるので、ここでは引き継ぎ書を受け取るだけにし、ターンの終わりに切り替える。 */
    request: (id: string, note: string): void => {
      const next = contexts.latestOf(id);
      if (next !== id) throw new Refused(handedOver(look.titleOf(next) ?? next));
      const p = pendings.get(id);
      if (p?.switching) throw new Refused('もう次の会話へ切り替えています');
      if (p) return void (p.note = note);
      if (control.isMoving(id)) throw new Refused('引き取りか端末への受け渡しの途中です');
      checkIdentity(id);
      checkLaunch(id);
      pendings.set(id, { startedBy: { kind: 'agent', id }, note, wasRunning: true });
      control.publish(id);
      // ターンの外から呼ばれたら終わりの知らせは来ないので、答えを返した後に切り替える。流した発言があれば、これからのターンの終わりを待つ。
      if (!control.isBusy(id) && !store.hasWriting(id)) setImmediate(() => void go(id));
    },

    close: (): void => {
      closed = true;
      for (const p of pendings.values()) clearTimeout(p.timer);
    },
  } satisfies HandoverFlow & Record<string, unknown>;
};

/** 命令 context handover。会話が自分の仕事を次の会話へ渡す。 */
export const contextHandoverCommand = (deps: { contexts: Contexts; request: (id: string, note: string) => void }): Command => ({
  scope: CONTEXT_SCOPE,
  verb: 'handover',
  summary:
    '自分の仕事を新しい会話へ引き継ぐ。今のターンが終わると自分は止まり、同じコンテキストの新しい会話が引き継ぎ書を読んで続ける。担当のタスクと外の参照も移る。コンテキストウィンドウが残り少なくなり、仕事の区切りがよいときに呼ぶ。裏で動かしているコマンドは引き継がれずに止まる',
  args: { note: '引き継ぎ書。今の状況（済んだこと、途中のこと、変更したファイルとブランチ、分かったこと）と、次の一手。次の会話は自分の履歴を持たないので、要ることを書く' },
  run: write(deps.contexts, (own, args) => {
    const note = str(args.note)?.trim();
    if (!note) throw new Error('note（引き継ぎ書）を渡してください。');
    deps.request(own.conversation, note);
    return { handover: 'accepted', notice: '引き継ぎ書を受け取りました。このターンが終わると、新しい会話が仕事を続けます。新しい作業は始めず、ターンを終えてください。' };
  }),
});
