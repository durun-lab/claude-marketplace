// セッションのチャット。会話の一覧、履歴、送信欄を、ctx.host.sessions の契約だけで描く。
import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, type Conversation, defineApp, type SettingSchema, type StartOptions } from '@durun-os/sdk';
import { AccountPanel } from './accountSwitch.tsx';
import { type ChatState, type ChatStore, createChatStore, migrateState, STATE_VERSION } from './chatState.ts';
import { Composer } from './composer.tsx';
import { FailedList } from './failed.tsx';
import { HandedOver, useFollowHandover } from './handover.tsx';
import { HeldList, useDeliveries } from './held.tsx';
import { useAccounts, useConversations, useHistory } from './hooks.ts';
import { IdentityCheck } from './identity.tsx';
import { heldOf, latestOf, ownerLabel, PERMISSION_MODES, stateLabel, unseenItems, waitingKey } from './model.ts';
import { Head, NewConversation, Ops } from './panels.tsx';
import { ItemView, ReplyContext, type ReplyView } from './parts.tsx';
import { PendingList } from './pending.tsx';
import { Placed, PlaceOps, ViewSelect } from './places.tsx';
import { inView, type View } from './placesModel.ts';
import { Title } from './rename.tsx';
import { type Rewound, useRewind } from './rewind.tsx';
import './style.css';

/** 新しい会話の欄の初期値。欄で選び替えても書き換えない（Claude Code の model と permissions.defaultMode の設定と同じ位置づけ）。 */
const SETTINGS: readonly SettingSchema[] = [
  { key: 'session-chat.model', type: 'string', title: 'モデル', help: '新しい会話の既定のモデル。空なら Claude Code の既定。opus や sonnet などの別名か、モデル名を書く。', default: '' },
  { key: 'session-chat.permissionMode', type: 'enum', title: '権限', help: '新しい会話の既定の権限モード。', default: 'default', options: PERMISSION_MODES.map((m) => ({ value: m.value, label: m.label, description: m.description })) },
];

const manifest = defineApp({ id: 'session-chat', title: 'セッション', icon: '💬', capabilities: ['sessions', 'sessions.control', 'storage', 'settings', 'open', 'contexts', 'contexts.control'], stateVersion: STATE_VERSION, defaultSize: [720, 600], settings: SETTINGS });

type Ctx = AppContext<typeof manifest, ChatState>;

/** 末尾に付いている間は新しい項目に追従し、上へ読み進めている間は動かさない。 */
const NEAR_BOTTOM_PX = 40;

/** 部品の ListBox は 1 行の高さに固定されているので、2 行の行は同じクラスで自前に並べる。 */
const ConversationList = ({ list, view, selected, onSelect }: { list: Conversation[]; view: View; selected: string; onSelect: (c: Conversation) => void }) => (
  <div class="ui-list" role="listbox" tabIndex={0}>
    {inView(list, view).map((c) => (
      <div key={c.id} class="ui-list-item session-chat-row" role="option" aria-selected={c.id === selected} onPointerDown={() => onSelect(c)}>
        <span class="session-chat-rowtitle">{c.title}</span>
        <span class="session-chat-rowmeta">
          {latestOf(list, c.id) ? '引き継ぎ済み' : stateLabel(c)} · {ownerLabel(c)}
        </span>
      </div>
    ))}
  </div>
);

/** waiting はまだ届いていない送信の項目。履歴ではなく送信欄の上に出す。 */
const Log = ({ ctx, c, waiting, rewound, reply }: { ctx: Ctx; c: Conversation; waiting: Set<string | undefined>; rewound: Rewound; reply: ReplyView }) => {
  const { id } = c;
  const h = useHistory(ctx.host.sessions, id);
  const rewind = useRewind({ c, sessions: ctx.host.sessions, items: h.items, hasMore: h.hasMore, done: rewound });
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (pinned.current) el.scrollTo({ top: el.scrollHeight });
    else el.scrollTop += el.scrollHeight - height.current;
    height.current = el.scrollHeight;
  }, [h.items, reply.source]);
  useEffect(() => {
    pinned.current = true;
  }, [id]);
  // 返答のリンクを押すと隣に葉が開き、組み替えで DOM ごと移って送った位置が 0 に戻る。読んでいた位置を割合で覚え、大きさが変わったときに戻す。
  const reading = useRef(0);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return undefined;
    const watch = new ResizeObserver(() => {
      if (pinned.current) el.scrollTo({ top: el.scrollHeight });
      else if (el.scrollTop === 0 && reading.current > 0) el.scrollTop = reading.current * el.scrollHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const onScroll = (): void => {
    const el = log.current;
    if (!el) return;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    reading.current = el.scrollTop / el.scrollHeight;
  };
  const older = (): void => {
    pinned.current = false;
    h.loadOlder();
  };
  return (
    <div class="session-chat-log" ref={log} onScroll={onScroll}>
      {h.hasMore && (
        <div class="session-chat-older">
          <Button compact onClick={older} disabled={h.loading}>
            {h.loading ? '読み込み中' : '古い分を読む'}
          </Button>
        </div>
      )}
      {h.error && <div class="session-chat-error">{h.error}</div>}
      <ReplyContext.Provider value={reply}>
        {h.items.filter((i) => !waiting.has(i.id)).map((i) => (
          <ItemView key={i.id} item={i} {...rewind(i)} />
        ))}
      </ReplyContext.Provider>
    </div>
  );
};

type PaneProps = { ctx: Ctx; store: ChatStore; c: Conversation; list: Conversation[]; next: Conversation | undefined; choose: (c: Conversation, text?: string) => void };

const Pane = ({ ctx, store, c, list, next, choose }: PaneProps) => {
  const [error, setError] = useState('');
  const accounts = useAccounts(ctx.host.sessions);
  // 送信欄は書きかけを自分で持つので、外から本文を入れるときは作り直す。
  const [composer, setComposer] = useState(0);
  const fill = (text: string): void => {
    store.fill(c.id, text);
    setComposer((n) => n + 1);
  };
  const rewound: Rewound = (to, as, text) => (as === 'fork' ? choose(to, text) : fill(text));
  const [source, setSource] = useState(store.get().replies === 'source');
  const showSource = (v: boolean): void => {
    setSource(v);
    store.patch({ replies: v ? 'source' : 'rendered' });
  };
  const reply = useMemo<ReplyView>(() => ({ source, open: (url) => ctx.host.open({ action: 'view', type: 'browser', target: url, ...(c.context ? { context: c.context } : {}) }) }), [source, c.context]);
  const deliveries = useDeliveries(ctx.host.sessions, c.id);
  const [switching, setSwitching] = useState(false);
  const checking = !next && !c.place && c.unverifiedIdentity;
  return (
    <>
      <Head c={c} accounts={accounts} title={<Title key={c.id} c={c} sessions={ctx.host.sessions} fail={setError} />} open={switching} {...(checking ? {} : { toggle: () => setSwitching(!switching) })} />
      {switching && !checking && <AccountPanel c={c} accounts={accounts} held={heldOf(deliveries).length} sessions={ctx.host.sessions} close={() => setSwitching(false)} />}
      <Ops key={c.id} c={c} sessions={ctx.host.sessions} fail={setError} review={() => ctx.host.open({ action: 'view', type: 'review', target: c.id, ...(c.context ? { context: c.context } : {}) })} handover={() => ctx.host.contexts.handover(c.id)} source={source} setSource={showSource} />
      {error && <div class="session-chat-error session-chat-banner">{error}</div>}
      <Log ctx={ctx} c={c} waiting={unseenItems(deliveries)} rewound={rewound} reply={reply} />
      {/* 会話ごとに作り直し、畳んだ欄は選び直すと開く。 */}
      <div class="session-chat-waiting" key={c.id}>
        <PendingList c={c} order={waitingKey(c, deliveries)} sessions={ctx.host.sessions} fail={setError} />
        {checking && <IdentityCheck c={c} seen={checking} accounts={accounts} held={heldOf(deliveries).length} sessions={ctx.host.sessions} />}
        {!c.place && <FailedList c={c} all={deliveries} list={list} sessions={ctx.host.sessions} fill={fill} />}
        {!next && !c.place && <HeldList c={c} all={deliveries} list={list} sessions={ctx.host.sessions} fill={fill} />}
      </div>
      {c.place ? <Placed c={c} sessions={ctx.host.sessions} fail={setError} /> : next ? <HandedOver c={c} open={() => choose(next)} /> : <Composer key={composer} c={c} sessions={ctx.host.sessions} store={store} />}
    </>
  );
};

const Chat = ({ ctx, store }: { ctx: Ctx; store: ChatStore }) => {
  const list = useConversations(ctx.host.sessions);
  const accounts = useAccounts(ctx.host.sessions);
  const [selected, setSelected] = useState(ctx.intent.target ?? '');
  const [cwd, setCwd] = useState(store.get().cwd);
  const [startError, setStartError] = useState('');
  const [view, setView] = useState<View>('list');
  // 葉の Intent に会話のコンテキストを書き、資料などの同じコンテキストの葉がこの葉の隣に開くようにする。
  const intent = useRef(ctx.intent);
  const point = (c: Pick<Conversation, 'id' | 'context'>): void => {
    const next = { action: intent.current.action, type: intent.current.type, target: c.id, ...(c.context ? { context: c.context } : {}) };
    if (next.target === intent.current.target && next.context === intent.current.context) return;
    intent.current = next;
    ctx.setIntent(next);
  };
  const show = (c: Conversation): void => {
    setSelected(c.id);
    point(c);
  };
  const choose = (c: Conversation, text = ''): void => {
    if (text) store.fill(c.id, text);
    show(c);
  };
  const start = (opts: StartOptions): void => {
    if (!cwd.trim()) return;
    store.patch({ cwd });
    ctx.host.sessions.start(opts).then((c) => (setView('list'), choose(c)), (e: Error) => setStartError(e.message));
  };
  const conversation = list.find((c) => c.id === selected);
  useFollowHandover({ list, shown: selected, live: store.get().live, keep: (live) => store.patch({ live }), show: (c) => (store.moveDraft(selected, c.id), show(c)) });
  // 開き直した葉の Intent にコンテキストが無ければ、一覧が届いたときに書き足す。
  useEffect(() => {
    if (conversation) point(conversation);
  }, [conversation?.id, conversation?.context]);
  return (
    <div class="session-chat-main">
      <div class="session-chat-side">
        <NewConversation cwd={cwd} setCwd={setCwd} onStart={start} error={startError} settings={ctx.host.settings} accounts={accounts} />
        <ViewSelect list={list} view={view} onChange={setView} />
        <ConversationList list={list} view={view} selected={selected} onSelect={(c) => choose(c)} />
        {conversation && <PlaceOps key={conversation.id} c={conversation} sessions={ctx.host.sessions} />}
      </div>
      <div class="session-chat-pane">{conversation ? <Pane key={conversation.id} ctx={ctx} store={store} c={conversation} list={list} next={latestOf(list, conversation.id)} choose={choose} /> : <div class="session-chat-head">会話を選んでください</div>}</div>
    </div>
  );
};

export const sessionChatApp: AppModule<typeof manifest, ChatState> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('session-chat');
    const store = createChatStore(ctx.state, ctx.host.storage.save);
    render(
      <AppBoundary onError={ctx.fail}>
        <Chat ctx={ctx} store={store} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => store.close(), dispose: () => render(null, el) };
  },
  migrate: migrateState,
};
