// アプリ「資料」。コンテキストに足した資料の本文を出す。葉の Intent の context と target（資料の id）から開き直す。
// 本文の Markdown は整形して描き、元の文字の表示にも切り替えられる。
import { type ComponentChildren, render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, type ContextDoc, type ContextRef, defineApp, Toolbar } from '@durun-os/sdk';
import { type DocState, type DocView, viewOf } from './model.ts';
import { MarkdownView } from './view.tsx';
import './style.css';

const manifest = defineApp({ id: 'doc', title: '資料', icon: '📄', capabilities: ['contexts', 'open', 'storage'], stateVersion: 1, defaultSize: [560, 480] });

type Ctx = AppContext<typeof manifest, DocState>;
type Props = { ctx: Ctx; initial: DocView; save: (view: DocView) => void };

/**
 * 本文を送る枠。葉は組み替えで DOM ごと移り、送った位置が 0 に戻る。リンクを押すと隣に葉が開いて組み替わるので、
 * 読んでいた位置を割合で覚え、大きさが変わったときに戻す。
 */
const Body = ({ children }: { children: ComponentChildren }) => {
  const el = useRef<HTMLDivElement>(null);
  const read = useRef(0);
  useLayoutEffect(() => {
    const body = el.current;
    if (!body) return;
    const watch = new ResizeObserver(() => {
      if (body.scrollTop === 0 && read.current > 0) body.scrollTop = read.current * body.scrollHeight;
    });
    watch.observe(body);
    return () => watch.disconnect();
  }, []);
  const onScroll = (): void => {
    if (el.current) read.current = el.current.scrollTop / el.current.scrollHeight;
  };
  return (
    <div class="doc-body" ref={el} onScroll={onScroll}>
      {children}
    </div>
  );
};

const View = ({ ctx, initial, save }: Props) => {
  const [doc, setDoc] = useState<ContextDoc | undefined>();
  const [error, setError] = useState('');
  const [view, setView] = useState(initial);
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
  const show = (next: DocView) => (): void => {
    setView(next);
    save(next);
  };
  const openUrl = (url: string): void => ctx.host.open({ action: 'view', type: 'browser', target: url, ...(context ? { context } : {}) });
  return (
    <div class="doc-main">
      <div class="doc-head">
        <div class="doc-title" title={title || doc.ref.title}>
          {title || doc.ref.title}
        </div>
        <Toolbar
          items={[
            { id: 'rendered', label: '整形', title: 'Markdown を整形した表示', on: view === 'rendered', onClick: show('rendered') },
            { id: 'source', label: '原文', title: 'Markdown の文字のままの表示', on: view === 'source', onClick: show('source') },
          ]}
        />
      </div>
      <Body key={view}>{view === 'rendered' ? <MarkdownView body={doc.body} open={openUrl} /> : <div class="doc-source">{doc.body}</div>}</Body>
    </div>
  );
};

export const docApp: AppModule<typeof manifest, DocState> = {
  manifest,
  mount: (el, ctx) => {
    let view = viewOf(ctx.state);
    const save = (next: DocView): void => {
      view = next;
      ctx.host.storage.save({ view });
    };
    el.classList.add('doc');
    render(
      <AppBoundary onError={ctx.fail}>
        <View ctx={ctx} initial={view} save={save} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => ({ view }), dispose: () => render(null, el) };
  },
};
