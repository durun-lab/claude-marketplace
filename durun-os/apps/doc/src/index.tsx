// アプリ「資料」。コンテキストに足した資料の本文を出す。葉の Intent の context と target（資料の id）から開き直す。
// 本文は Markdown のまま折り返して出す。整形して描くのは、描き方を決めてから足す。
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, type ContextDoc, type ContextRef, defineApp } from '@durun-os/sdk';
import './style.css';

const manifest = defineApp({ id: 'doc', title: '資料', icon: '📄', capabilities: ['contexts'], stateVersion: 1, defaultSize: [560, 480] });

type Ctx = AppContext<typeof manifest, never>;

const View = ({ ctx }: { ctx: Ctx }) => {
  const [doc, setDoc] = useState<ContextDoc | undefined>();
  const [error, setError] = useState('');
  const { context, target } = ctx.intent;
  useEffect(() => {
    if (!context || !target) return setError('開く資料が決まっていません');
    ctx.host.contexts.doc(context, target).then(setDoc, (e: Error) => setError(e.message));
  }, [context, target]);
  // 題名は人間と会話が変えるので、コンテキストを追って、本文の上と窓の見出しに出す。
  const [title, setTitle] = useState('');
  useEffect(() => {
    if (!context || !target) return undefined;
    const learn = (refs: ContextRef[] = []): void => setTitle((now) => refs.find((r) => r.id === target)?.title ?? now);
    return ctx.host.contexts.watchOne(context, { snapshot: (c) => learn(c.refs), delta: (p) => learn(p.refs?.upsert) });
  }, [context, target]);
  useEffect(() => void (title && ctx.setIntent({ ...ctx.intent, title })), [title]);
  if (error) return <div class="doc-main doc-error">{error}</div>;
  if (!doc) return <div class="doc-main doc-error">読み込み中</div>;
  return (
    <div class="doc-main">
      <div class="doc-title">{title || doc.ref.title}</div>
      <div class="doc-body">{doc.body}</div>
    </div>
  );
};

export const docApp: AppModule<typeof manifest, never> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('doc');
    render(
      <AppBoundary onError={ctx.fail}>
        <View ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};
