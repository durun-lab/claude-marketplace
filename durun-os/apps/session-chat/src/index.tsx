// セッションのチャット。会話の一覧、履歴、送信欄を、ctx.host.sessions の契約だけで描く。
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, Button, type Conversation, defineApp, type Item, ListBox, TextArea, TextInput } from '@durun-os/sdk';
import { applyHistory, applyList, partText, stateLabel } from './model.ts';
import './style.css';

const manifest = defineApp({ id: 'session-chat', title: 'セッション', icon: '💬', capabilities: ['sessions', 'sessions.control', 'storage'], stateVersion: 2, defaultSize: [720, 600] });

/** 新しい会話の作業フォルダを、次に開いたときも出す。 */
type ChatState = { cwd: string };
type Ctx = AppContext<typeof manifest, ChatState>;

const newClientId = (): string => crypto.randomUUID();

const WHO: Record<Item['kind'], string> = { user: 'あなた', assistant: 'Claude', tool: 'ツールの結果', compact: '要約', clear: '区切り', notice: '知らせ', unknown: '読めない行' };

const ItemView = ({ item }: { item: Item }) => (
  <div class={`session-chat-item session-chat-${item.kind}${item.draft ? ' session-chat-draft' : ''}`}>
    <div class="session-chat-who">{WHO[item.kind]}</div>
    <div class="session-chat-body">{item.parts.map(partText).join('\n')}</div>
  </div>
);

const useConversations = (ctx: Ctx): Conversation[] => {
  const [list, setList] = useState<Conversation[]>([]);
  useEffect(() => ctx.host.sessions.watch({ snapshot: (v) => setList(v), delta: (p) => setList((l) => applyList(l, p)) }), []);
  return list;
};

/** 開いている会話の履歴。購読は dispose で外れるので、会話を替えたら前の会話の差分は捨てる。 */
const useHistory = (ctx: Ctx, id: string): Item[] => {
  const [items, setItems] = useState<Item[]>([]);
  const current = useRef(id);
  useEffect(() => {
    current.current = id;
    setItems([]);
    if (!id) return;
    ctx.host.sessions.history.watch(id, {
      snapshot: (v) => current.current === id && setItems(v.items),
      delta: (p) => current.current === id && setItems((l) => applyHistory(l, p)),
    });
  }, [id]);
  return items;
};

const Composer = ({ ctx, conversation }: { ctx: Ctx; conversation: Conversation }) => {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const can = conversation.can.send;
  const send = (): void => {
    if (!text.trim() || can !== true) return;
    setError('');
    ctx.host.sessions.send(conversation.id, { clientId: newClientId(), text }).then(() => setText(''), (e: Error) => setError(e.message));
  };
  return (
    <div class="session-chat-composer" onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && send()}>
      <TextArea value={text} onInput={setText} rows={3} placeholder={can === true ? '発言（Ctrl+Enter で送る）' : can.no} disabled={can !== true} />
      <div class="session-chat-composer-row">
        <span class="session-chat-error">{error}</span>
        <Button primary onClick={send} disabled={can !== true || !text.trim()}>
          送る
        </Button>
      </div>
    </div>
  );
};

const NewConversation = ({ ctx, onStarted }: { ctx: Ctx; onStarted: (c: Conversation) => void }) => {
  const [cwd, setCwd] = useState(ctx.state?.cwd ?? '');
  const [error, setError] = useState('');
  const start = (): void => {
    if (!cwd.trim()) return;
    ctx.host.storage.save({ cwd });
    ctx.host.sessions.start({ cwd: cwd.trim() }).then(onStarted, (e: Error) => setError(e.message));
  };
  return (
    <div class="session-chat-new">
      <TextInput value={cwd} onInput={setCwd} onEnter={start} placeholder="作業フォルダ" />
      <Button onClick={start} disabled={!cwd.trim()}>
        新しい会話
      </Button>
      {error && <div class="session-chat-error">{error}</div>}
    </div>
  );
};

const Chat = ({ ctx }: { ctx: Ctx }) => {
  const list = useConversations(ctx);
  const [selected, setSelected] = useState(ctx.intent.target ?? '');
  const items = useHistory(ctx, selected);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => void log.current?.scrollTo({ top: log.current.scrollHeight }), [items]);
  const choose = (id: string): void => {
    setSelected(id);
    ctx.setIntent({ ...ctx.intent, target: id });
  };
  const conversation = list.find((c) => c.id === selected);
  return (
    <div class="session-chat-main">
      <div class="session-chat-side">
        <NewConversation ctx={ctx} onStarted={(c) => choose(c.id)} />
        <ListBox items={list.map((c) => ({ id: c.id, label: `${c.title}（${stateLabel(c)}）` }))} selected={selected} onSelect={choose} />
      </div>
      <div class="session-chat-pane">
        {conversation ? <div class="session-chat-head">{conversation.title} — {stateLabel(conversation)}{conversation.reason ? `：${conversation.reason}` : ''}</div> : <div class="session-chat-head">会話を選ぶか、新しく始めてください</div>}
        <div class="session-chat-log" ref={log}>
          {items.map((i) => (
            <ItemView key={i.id} item={i} />
          ))}
        </div>
        {conversation && <Composer ctx={ctx} conversation={conversation} />}
      </div>
    </div>
  );
};

export const sessionChatApp: AppModule<typeof manifest, ChatState> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('session-chat');
    render(
      <AppBoundary onError={ctx.fail}>
        <Chat ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
  // 版 1 は保存値を持たなかった。
  migrate: () => undefined,
};
