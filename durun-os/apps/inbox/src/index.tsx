// アプリ「要対応」。人間の答えを待っている会話と見ていない知らせを、コンテキストとデスクトップをまたいで 1 か所に並べ、押すと会話の葉へ飛ぶ。
// 許可の確認は、行の下の「許す」「断る」でその場で答えられる。
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, type AttentionList, type ContextSummary, type Conversation, defineApp, LinkButton, Select } from '@durun-os/sdk';
import { useAnswer } from './answer.ts';
import { AskLine } from './asks.tsx';
import { createSettle, orderKey } from './guard.ts';
import { ALL, applyPatch, optionsOf, type Row, rowsOf } from './model.ts';
import { type Ask, asksOf } from './permission.ts';
import './style.css';

const manifest = defineApp({ id: 'inbox', title: '要対応', icon: '📥', capabilities: ['attention', 'contexts', 'sessions', 'sessions.control'], stateVersion: 1, defaultSize: [640, 360] });

type Ctx = AppContext<typeof manifest, never>;

type Answering = ReturnType<typeof useAnswer>;
type RowProps = { row: Row; asks: Ask[]; answering: Answering; settled: boolean; reveal: () => void };

/** 1 つの会話の行。許可の確認は会話の行の下に並べ、押しても会話へは飛ばない。 */
const Rows = ({ row: r, asks, answering: { busy, refused, answer }, settled, reveal }: RowProps) => (
  <tbody>
    <tr class="inbox-row" onClick={reveal}>
      <td>{r.icon} {r.kind}</td>
      {/* 行のどこを押しても飛ぶ。ボタンはキーボードと読み上げのために置き、押した知らせは行が受ける。 */}
      <td title={r.title}><LinkButton>{r.title}</LinkButton></td>
      <td title={r.body}>{r.body}</td>
      <td class="inbox-context" title={r.context}>{r.context}</td>
      <td>{r.at}</td>
    </tr>
    {(asks.length > 0 || refused?.conversation === r.id) && (
      <tr>
        {/* 狭い葉ではコンテキストの列が畳まれるので、残りの 4 列にまたがせ、5 列目は同じく畳まれるセルで埋める。 */}
        <td class="inbox-asks" colSpan={4}>
          {asks.map((a) => (
            <AskLine key={a.id} ask={a} busy={busy.has(a.id)} settled={settled} onAnswer={(allow) => answer({ conversation: r.id, title: r.title }, a.id, allow)} />
          ))}
          {refused?.conversation === r.id && <div class="inbox-refused" role="alert">{refused.reason}</div>}
        </td>
        <td class="inbox-context" />
      </tr>
    )}
  </tbody>
);

/** 一覧の並びが落ち着いているか。並びが変わった描画から、しばらく偽になる。 */
const useSettled = (key: string): boolean => {
  const [, redraw] = useState(0);
  const settle = useRef<ReturnType<typeof createSettle>>();
  settle.current ??= createSettle(() => redraw((n) => n + 1));
  useEffect(() => () => settle.current?.stop(), []);
  return settle.current.see(key);
};

const View = ({ ctx }: { ctx: Ctx }) => {
  const { attention, contexts, sessions } = ctx.host;
  const [list, setList] = useState<AttentionList>({ needs: [], working: [] });
  const [known, setKnown] = useState<ContextSummary[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState(ALL);
  const answering = useAnswer(sessions);
  useEffect(() => {
    const stops = [
      attention.watch(setList),
      contexts.watch({ snapshot: setKnown, delta: (p) => setKnown((l) => applyPatch(l, p)) }),
      sessions.watch({ snapshot: setConversations, delta: (p) => setConversations((l) => applyPatch(l, p)) }),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  const rows = rowsOf(list, known, selected, Date.now()).map((row) => ({ row, id: row.id, asks: asksOf(conversations.find((c) => c.id === row.id)) }));
  const { refused } = answering;
  const settled = useSettled(orderKey(rows.map((r) => ({ id: r.id, asks: r.asks.map((a) => a.id) })), refused?.conversation));
  return (
    <div class="inbox-main">
      <Select value={selected} options={optionsOf(list, known, selected)} onChange={setSelected} width="100%" />
      {/* 行ごと消えた会話の断られた理由は、一覧の上に出す。 */}
      {refused && !rows.some((r) => r.id === refused.conversation) && <div class="inbox-refused" role="alert">{refused.title}: {refused.reason}</div>}
      <div class="inbox-list">
        {rows.length ? (
          <table class="inbox-table">
            <thead>
              <tr>
                <th scope="col" class="inbox-kind">種類</th>
                <th scope="col">会話</th>
                <th scope="col">内容</th>
                <th scope="col" class="inbox-context">コンテキスト</th>
                <th scope="col" class="inbox-at">時刻</th>
              </tr>
            </thead>
            {rows.map((r) => (
              <Rows key={r.id} row={r.row} asks={r.asks} settled={settled} answering={answering} reveal={() => attention.reveal(r.id)} />
            ))}
          </table>
        ) : (
          <div class="inbox-empty">なし</div>
        )}
      </div>
    </div>
  );
};

export const inboxApp: AppModule<typeof manifest, never> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('inbox');
    render(
      <AppBoundary onError={ctx.fail}>
        <View ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};
