// 会話の知らせを OS へ出す。会話の一覧はバスの資源 conversations を見張り、印と知らせの決め方は system の attention に任せる。
// 通知を押すと、その会話の葉のデスクトップへ移り、枠を手前に出し、OS の窓を前に出す（ブラウザの Notification の onclick で clients.focus するのと同じ）。
import { app, type BrowserWindow, nativeImage, Notification } from 'electron';
import type { AttentionKind, Conversation, ReviewRequest, ReviewsPatch } from '@durun-os/sdk';
import type { BusMessage, ResourceSnapshot } from '@durun-os/server/protocol';
import { type AttentionSummary, type AttentionView, conversationIntent, createAttention, emptyAttention, inboxLeaf, type Notice, type NotifyMode, openInboxAction, outerOfLeaf, revealLeaf, reviewIntent, reviewLeaf, targetLeaf } from '@durun-os/system/attention';
import { createBusClient } from '@durun-os/system/bus';
import { frontLeaves } from '@durun-os/system/layout';
import type { LayoutAction, LayoutDoc } from '@durun-os/system/types';
import { applyBadge, badgePlan, OVERLAY_SIZE, overlayBitmap } from './badge.ts';

type Deps = {
  read: (resource: string) => Promise<ResourceSnapshot | undefined>;
  doc: () => LayoutDoc;
  apply: (a: LayoutAction) => void;
  host: () => BrowserWindow | null;
  /** 外の窓の id から OS の窓。 */
  outer: (id: string) => BrowserWindow | undefined;
  windows: () => BrowserWindow[];
  setting: (key: string) => unknown;
  broadcast: (channel: string, ...args: unknown[]) => void;
  /** 閉じているコンテキストなら開き直す。 */
  openContext: (id: string) => Promise<void>;
};

type Patch = { upsert: Conversation[]; remove: string[] };

const NOTIFY_MODES: readonly NotifyMode[] = ['unseen', 'always', 'off'];

export const createAttentionHost = (d: Deps) => {
  let current: AttentionView = emptyAttention();
  let summary: AttentionSummary = { working: 0, waiting: 0, alert: 0, needs: 0 };
  let list = new Map<string, Conversation>();
  let reviews = new Map<string, ReviewRequest>();
  let loaded = false;
  let reviewsLoaded = false;
  // Electron の通知は参照が切れると押しても何も起きないので、閉じるまで持つ。
  const shown = new Set<Notification>();
  const flashing = new Set<BrowserWindow>();
  const overlay = nativeImage.createFromBitmap(overlayBitmap(), { width: OVERLAY_SIZE, height: OVERLAY_SIZE });

  const alive = (w: BrowserWindow | null | undefined): w is BrowserWindow => !!w && !w.isDestroyed();
  const windowOf = (leaf: string): BrowserWindow | undefined => {
    const o = outerOfLeaf(d.doc(), leaf);
    const w = o ? d.outer(o) : d.host();
    return alive(w) ? w : undefined;
  };
  /** 人間が見ている葉。画面に出ていて、載せている OS の窓にフォーカスがある（Slack が、開いているチャンネルを窓が前にある間は知らせないのと同じ）。 */
  const looking = (doc: LayoutDoc): ((leaf: string) => boolean) => {
    const front = new Set(frontLeaves(doc));
    return (leaf) => {
      const w = front.has(leaf) ? windowOf(leaf) : undefined;
      return !!w && w.isFocused() && !w.isMinimized();
    };
  };

  /** 知らせのある葉を載せた窓を、前に無い間だけ点滅させる。前に出たら止める。 */
  const flash = (): void => {
    const want = new Set<BrowserWindow>();
    const on = d.setting('notify.flash') !== false;
    for (const [leaf, m] of Object.entries(current.marks)) {
      const w = on && m.alert ? windowOf(leaf) : undefined;
      if (w) want.add(w);
    }
    for (const w of d.windows().filter(alive)) {
      const lit = want.has(w) && !w.isFocused();
      if (lit === flashing.has(w)) continue;
      w.flashFrame(lit);
      if (lit) flashing.add(w);
      else flashing.delete(w);
    }
  };

  const badge = (): void => {
    const w = d.host();
    if (!alive(w)) return;
    applyBadge(process.platform, {
      setOverlayIcon: (on, description) => w.setOverlayIcon(on ? overlay : null, description),
      setProgress: (on) => w.setProgressBar(on ? 2 : -1, { mode: on ? 'indeterminate' : 'none' }),
      setDockBadge: (text) => app.dock?.setBadge(text),
      setBadgeCount: (n) => void app.setBadgeCount(n),
    }, badgePlan(summary));
  };

  /** 葉を見える所へ出し、載せている OS の窓を前に出す。葉が無ければ open で開く。 */
  const front = (leaf: string | undefined, open: LayoutAction | undefined): void => {
    if (leaf) for (const a of revealLeaf(d.doc(), leaf).actions) d.apply(a);
    else if (open) d.apply(open);
    const w = leaf ? windowOf(leaf) : d.host();
    if (!alive(w)) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  };

  /** その会話の差分の葉を出す。頼まれた範囲は葉が選ぶ。無ければ、会話の窓から開くのと同じく会話の葉の隣に開く。 */
  const revealReview = (id: string, c: Conversation | undefined): void => {
    if (c && !reviewLeaf(d.doc(), id)) {
      const near = targetLeaf(d.doc(), id);
      d.apply({ type: 'openIntent', intent: reviewIntent(c), ...(near ? { near } : {}) });
    }
    front(reviewLeaf(d.doc(), id), undefined);
  };

  /** kind は飛ぶ元の知らせの種類。省くと、要対応に今出している種類。 */
  const reveal = async (id: string, kind: AttentionKind | undefined = att.kindOf(id)): Promise<void> => {
    const c = list.get(id);
    // 片付けた窓の中に会話の葉があるので、先に配置を戻してから探す。
    if (c?.context) await d.openContext(c.context);
    if (kind === 'review') return revealReview(id, c);
    front(targetLeaf(d.doc(), id), c && { type: 'openIntent', intent: conversationIntent(c) });
  };

  const openInbox = (): void => front(inboxLeaf(d.doc()), openInboxAction(d.doc()));

  const notify = (n: Notice): void => {
    console.log(`notify ${n.kind} ${n.conversation}`);
    if (!Notification.isSupported()) return;
    const note = new Notification({ title: n.title, body: n.body });
    shown.add(note);
    note.on('click', () => {
      shown.delete(note);
      void reveal(n.conversation, n.kind);
    });
    note.on('close', () => shown.delete(note));
    note.show();
  };

  const att = createAttention({
    notify,
    publish: (v, s) => {
      current = v;
      summary = s;
      d.broadcast('attention', current);
      badge();
      flash();
    },
  });

  const update = (): void => {
    const mode = d.setting('notify.desktop');
    att.setMode(NOTIFY_MODES.includes(mode as NotifyMode) ? (mode as NotifyMode) : 'unseen');
    att.update([...list.values()]);
  };

  const bus = createBusClient({ read: d.read });
  let unwatch = (): void => undefined;
  const watch = (): void => {
    unwatch();
    const off = [watchConversations(), watchReviews()];
    unwatch = () => off.forEach((fn) => fn());
  };
  const watchReviews = (): (() => void) => {
    const pass = (): void => att.reviews([...reviews.values()]);
    return bus.watch('reviews', {
      snapshot: (v) => {
        reviewsLoaded = true;
        reviews = new Map((v as ReviewRequest[]).map((r) => [r.id, r]));
        pass();
      },
      delta: (p) => {
        const patch = p as ReviewsPatch;
        for (const id of patch.remove) reviews.delete(id);
        for (const r of patch.upsert) reviews.set(r.id, r);
        pass();
      },
    });
  };
  const watchConversations = (): (() => void) =>
    bus.watch('conversations', {
      snapshot: (v) => {
        loaded = true;
        list = new Map((v as Conversation[]).map((c) => [c.id, c]));
        update();
      },
      delta: (p) => {
        const patch = p as Patch;
        for (const c of patch.upsert) list.set(c.id, c);
        for (const id of patch.remove) list.delete(id);
        update();
      },
    });

  /** 木か窓のフォーカスが変わったら、見ている葉を数え直す。 */
  const view = (): void => {
    att.view(d.doc(), looking(d.doc()));
    flash();
  };
  app.on('browser-window-focus', view);
  app.on('browser-window-blur', view);

  return {
    start: (): void => {
      view();
      watch();
    },
    /** バスのメッセージ。最初の読みがサーバーより先で空振りしたら、つながったときに読み直す。 */
    handle: (m: BusMessage): void => {
      if (m.kind === 'hello' && !(loaded && reviewsLoaded)) watch();
      bus.handle(m);
    },
    view,
    current: (): AttentionView => current,
    conversation: (id: string): Conversation | undefined => list.get(id),
    reveal,
    openInbox,
  };
};
