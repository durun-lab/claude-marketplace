// アプリ「要対応」。人間の答えを待っている会話と見ていない知らせを、コンテキストとデスクトップをまたいで 1 か所に並べ、押すと会話の葉へ飛ぶ。
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, type AttentionList, type ContextSummary, defineApp, LinkButton, Select } from '@durun-os/sdk';
import { ALL, applyContexts, optionsOf, rowsOf } from './model.ts';
import './style.css';

const manifest = defineApp({ id: 'inbox', title: '要対応', icon: '📥', capabilities: ['attention', 'contexts'], stateVersion: 1, defaultSize: [640, 360] });

type Ctx = AppContext<typeof manifest, never>;

const View = ({ ctx }: { ctx: Ctx }) => {
  const { attention, contexts } = ctx.host;
  const [list, setList] = useState<AttentionList>({ needs: [], working: [] });
  const [known, setKnown] = useState<ContextSummary[]>([]);
  const [selected, setSelected] = useState(ALL);
  useEffect(() => {
    const stops = [attention.watch(setList), contexts.watch({ snapshot: setKnown, delta: (p) => setKnown((l) => applyContexts(l, p)) })];
    return () => stops.forEach((stop) => stop());
  }, []);
  const rows = rowsOf(list, known, selected, Date.now());
  return (
    <div class="inbox-main">
      <Select value={selected} options={optionsOf(list, known, selected)} onChange={setSelected} width="100%" />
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
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} onClick={() => attention.reveal(r.id)}>
                  <td>{r.icon} {r.kind}</td>
                  {/* 行のどこを押しても飛ぶ。ボタンはキーボードと読み上げのために置き、押した知らせは行が受ける。 */}
                  <td title={r.title}><LinkButton>{r.title}</LinkButton></td>
                  <td title={r.body}>{r.body}</td>
                  <td class="inbox-context" title={r.context}>{r.context}</td>
                  <td>{r.at}</td>
                </tr>
              ))}
            </tbody>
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
