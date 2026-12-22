// 送信の列の保存と、届いたかの照合。送信は conversations.db に書いてから流し、会話ログに同じ uuid の行が出たときだけ recorded にする。
import { readFile } from 'node:fs/promises';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { Attachment, DeliveriesPatch, Delivery, Sender, UnsentDelivery } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import type { ConversationStore, DeliveryRow, DeliveryState } from './conversationStore.ts';
import { transcriptOf } from './conversationsRead.ts';

export const DELIVERIES_PREFIX = 'deliveries/';
export const deliveriesResource = (id: string): string => `${DELIVERIES_PREFIX}${id}`;
export const deliveriesIdOf = (resource: string): string | undefined => (resource.startsWith(DELIVERIES_PREFIX) ? resource.slice(DELIVERIES_PREFIX.length) : undefined);

const SNAPSHOT_LIMIT = 50;

/** 引き継ぎで次の会話に送る最初の発言の clientId の頭。前の会話から移した発言より先に流し、起動できなくても失わないために見分ける。 */
export const HANDOVER_MESSAGE = 'handover:';
export const opens = (d: DeliveryRow): boolean => d.clientId.startsWith(HANDOVER_MESSAGE);

/** まだ流していない送信か。流した後は Claude Code の側にあり、取り戻す手段が無い。 */
export const isUnsent = (r: DeliveryRow): boolean => r.state === 'queued' || r.state === 'held';

/** 送り手の印は本文に付くので、ほかの送り手の本文を人間が書き替えると誰の言葉か分からなくなる。直せるのは自分の送信だけにし、取り消しは送り手を問わず人間が決める。 */
const unsentCan = (r: DeliveryRow): UnsentDelivery['can'] => {
  // 失うと、次の会話が仕事を受け取らないまま始まる。
  if (opens(r)) return { edit: { no: '引き継ぎの最初の発言は直せません' }, cancel: { no: '引き継ぎの最初の発言は取り消せません' } };
  return { edit: r.sender.kind === 'human' ? true : { no: 'ほかの送り手の送信は直せません。取り消すことはできます' }, cancel: true };
};

export const toDelivery = (r: DeliveryRow): Delivery => ({
  clientId: r.clientId,
  state: r.state,
  item: r.uuid,
  ...(r.reason ? { reason: r.reason } : {}),
  ...(isUnsent(r) ? { unsent: { text: r.text, sender: r.sender, ...(r.files ? { files: r.files } : {}), can: unsentCan(r) } } : {}),
  ...(isLost(r) ? { failed: { text: r.text, sender: r.sender, ...(r.files ? { files: r.files.map((f) => f.name) } : {}) } } : {}),
});

/** 届かず、人間も送り手もまだ片付けていない送信。 */
export const isLost = (r: DeliveryRow): boolean => r.state === 'failed' && !r.dismissed;

/** onDelivered は、流した送信が届いたか失敗したかに決まったときと、届かなかった送信の片付けが変わったとき。会話の値が変わる。 */
type Deps = {
  store: ConversationStore;
  bus: Bus;
  platform: PlatformEnv;
  now: () => number;
  onDelivered?: (conversation: string) => void;
  onFailed?: (row: DeliveryRow) => void;
  /** 失敗が呼び手への答えで伝わる送信か。 */
  isAnswered?: (clientId: string) => boolean;
};

/** 画面に配る送信。終わったものは新しい順に一定の数までで、届かなかったものは片付くまで残す。 */
const snapshotOf = (rows: DeliveryRow[]): DeliveryRow[] => rows.filter((r, i) => i >= rows.length - SNAPSHOT_LIMIT || isLost(r));

export const createDeliveryQueue = ({ store, bus, platform, now, onDelivered, onFailed, isAnswered }: Deps) => {
  const defined = new Set<string>();

  /** 資源は会話ごと。画面が読む前でも、状態が変わる前でも、1 度だけ登録する。 */
  const ensureResource = (id: string): void => {
    if (defined.has(id)) return;
    defined.add(id);
    bus.defineResource(deliveriesResource(id), () => snapshotOf(store.deliveries({ conversation: id, settled: true })).map(toDelivery));
  };

  const publish = (row: DeliveryRow): void => {
    ensureResource(row.conversation);
    bus.publish(deliveriesResource(row.conversation), { upsert: [toDelivery(row)] } satisfies DeliveriesPatch);
  };

  const set = (row: DeliveryRow, state: DeliveryState, reason?: string): void => {
    if (row.state === state && row.reason === reason) return;
    const wasWriting = row.state === 'writing';
    const answered = state === 'failed' && isAnswered?.(row.clientId) === true;
    // 配る前に片付ける。一度でも数えに入ると、呼び手に返した失敗が OS の通知にも出る。
    if (answered) {
      store.setDismissed(row.clientId, true);
      row.dismissed = true;
    }
    store.setDelivery(row.clientId, state, reason);
    row.state = state;
    if (reason) row.reason = reason;
    else delete row.reason;
    publish(row);
    if (wasWriting) onDelivered?.(row.conversation);
    if (state === 'failed' && !answered) onFailed?.(row);
  };

  /** 届かなかった送信を片付ける。off で、まだ片付いていないものに戻す。 */
  const dismiss = (row: DeliveryRow, on = true): void => {
    store.setDismissed(row.clientId, on);
    if (on) row.dismissed = true;
    else delete row.dismissed;
    publish(row);
    onDelivered?.(row.conversation);
  };

  /** 直すか取り消す送信を引く。できなければ理由を返す。 */
  const pick = (id: string, clientId: string, op: 'edit' | 'cancel'): DeliveryRow | { no: string } => {
    const row = store.delivery(clientId);
    if (row?.conversation !== id) return { no: 'この会話で待っている送信ではありません' };
    if (!isUnsent(row)) return { no: row.state === 'cancelled' ? 'もう取り消した送信です' : 'もう送り始めたので、直すことも取り消すこともできません' };
    const can = unsentCan(row)[op];
    return can === true ? row : can;
  };

  /** 会話ログにこの uuid の行があるか。/clear の発言は前後どちらの id の会話ログにも載りうるので、新しい id から順に見る。読むだけで claude を起動しない。 */
  const inTranscript = async (id: string, uuid: string): Promise<boolean> => {
    const row = store.get(id);
    if (!row) return false;
    for (const seg of store.segments(id).reverse()) {
      const path = transcriptOf(store, platform, row, seg.claudeSessionId);
      if (!path) continue;
      try {
        if ((await readFile(path, 'utf8')).includes(uuid)) return true;
      } catch {
        // 消えた会話ログは、載っていないものとして次を見る。
      }
    }
    return false;
  };

  /** 流し始めた、または返ってきた送信のうち、会話ログに載ったものを recorded にする。 */
  const verify = async (id: string): Promise<void> => {
    const open = store.deliveries({ conversation: id, settled: false }).filter((d) => d.state === 'writing' || d.state === 'accepted');
    for (const d of open) if (await inTranscript(id, d.uuid)) set(d, 'recorded');
  };

  const writing = (id: string): DeliveryRow[] => store.deliveries({ conversation: id, settled: false }).filter((d) => d.state === 'writing');

  return {
    ensureResource,
    verify,
    inTranscript,
    set,
    dismiss,
    /** 同じ clientId が既にあればその行を返し、無ければ queued で保存する。 */
    enqueue: (id: string, clientId: string, uuid: string, text: string, sender: Sender, attachments: Attachment[] = []): { row: DeliveryRow; fresh: boolean } => {
      const known = store.delivery(clientId);
      if (known) return { row: known, fresh: false };
      const row: DeliveryRow = { clientId, uuid, conversation: id, text, sender, state: 'queued', createdAt: now(), ...(attachments.length ? { files: attachments.map(({ name, mediaType }) => ({ name, mediaType })) } : {}) };
      store.putDelivery(row, attachments);
      publish(row);
      return { row, fresh: true };
    },
    pick,
    /** 待つ順番と uuid は変えない。 */
    setText: (row: DeliveryRow, text: string): void => {
      store.setDeliveryText(row.clientId, text);
      row.text = text;
      publish(row);
    },
    /** まだ流していない送信。引き継ぎの最初の発言、人間の発言、ほかの順で、同じ送り手の中は保存した順。 */
    unsent: (id: string): DeliveryRow[] => {
      const rows = store.deliveries({ conversation: id, settled: false }).filter(isUnsent);
      const human = (d: DeliveryRow): boolean => d.sender.kind === 'human';
      return [...rows.filter(opens), ...rows.filter((d) => human(d) && !opens(d)), ...rows.filter((d) => !human(d) && !opens(d))];
    },
    open: (): DeliveryRow[] => store.deliveries({ settled: false }),
    find: (id: string, uuid: string): DeliveryRow | undefined => store.deliveries({ conversation: id, settled: false }).find((d) => d.uuid === uuid),
    /** 流したが、届いた知らせがまだ無い送信の clientId。 */
    writing: (id: string): string[] => writing(id).map((d) => d.clientId),
    /**
     * 流している最中にプロセスが終わった送信（lost）を failed にする。本文は表に残る。
     * 引き継ぎの最初の発言が届いていない会話は、まだ仕事を受け取っていないので、列に残して次の起動で流し直す。
     */
    failWriting: (id: string, lost: string[], reason: string): void => {
      const state = store.deliveries({ conversation: id, settled: false }).some(opens) ? 'held' : 'failed';
      for (const d of writing(id)) if (lost.includes(d.clientId)) set(d, state, reason);
    },
  };
};

export type DeliveryQueue = ReturnType<typeof createDeliveryQueue>;
