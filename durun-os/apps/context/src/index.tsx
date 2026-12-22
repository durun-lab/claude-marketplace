// アプリ「コンテキスト」。1 つの仕事に属するタスクと資料を束ねて見せる。葉の Intent の context が、どのコンテキストを出すかを決める。
// 範囲 context の MCP の命令はサーバーが答えるので、このアプリは commands を持たない。
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { AppBoundary, type AppContext, type AppModule, type Context, type ContextSummary, type Conversation, defineApp, GroupBox, ListBox, Select, Tree, type TreeNode } from '@durun-os/sdk';
import { Links } from './links.tsx';
import { applyContext, applyContexts, contextOptions, TASK_STATES, type TaskBranch, taskTree } from './model.ts';
import { Notes } from './notes.tsx';
import { Conversations } from './conversations.tsx';
import { Closed, CloseButton } from './state.tsx';
import './style.css';

const manifest = defineApp({ id: 'context', title: 'コンテキスト', icon: '🗂', capabilities: ['contexts', 'contexts.control', 'sessions', 'open'], stateVersion: 1, defaultSize: [360, 420] });

export type Ctx = AppContext<typeof manifest, never>;

const useContexts = (ctx: Ctx): ContextSummary[] => {
  const [list, setList] = useState<ContextSummary[]>([]);
  useEffect(() => ctx.host.contexts.watch({ snapshot: setList, delta: (p) => setList((l) => applyContexts(l, p)) }), []);
  return list;
};

/** 購読は外せないので、コンテキストを替えたら前のコンテキストの差分は捨てる。 */
const useContext = (ctx: Ctx, id: string): Context | undefined => {
  const [value, setValue] = useState<Context | undefined>();
  const current = useRef(id);
  useEffect(() => {
    current.current = id;
    setValue(undefined);
    if (!id) return;
    ctx.host.contexts.watchOne(id, {
      snapshot: (v) => current.current === id && setValue(v),
      delta: (p) => current.current === id && setValue((c) => c && applyContext(c, p)),
    });
  }, [id]);
  return value;
};

/** 会話の id から題名を引く。担当を id のまま出さないために読む。 */
const useTitles = (ctx: Ctx): Map<string, string> => {
  const [titles, setTitles] = useState(new Map<string, string>());
  useEffect(() => {
    const titled = (list: Conversation[]): [string, string][] => list.map((c) => [c.id, c.title]);
    ctx.host.sessions.watch({
      snapshot: (list) => setTitles(new Map(titled(list))),
      delta: (p) => setTitles((t) => new Map([...t, ...titled(p.upsert)])),
    });
  }, []);
  return titles;
};

const Tasks = ({ context, titles }: { context: Context; titles: Map<string, string> }) => {
  const branches: string[] = [];
  const toNode = ({ task, children }: TaskBranch): TreeNode => {
    if (children.length) branches.push(task.id);
    const { label, icon } = TASK_STATES[task.state];
    const assignee = task.assignee ? (titles.get(task.assignee) ?? task.assignee) : '';
    const meta = assignee ? `${label}・${assignee}` : label;
    return {
      id: task.id,
      icon: <span title={label}>{icon}</span>,
      label: (
        <>
          {task.title}
          <span class="context-task-meta" title={meta}>{meta}</span>
        </>
      ),
      children: children.map(toNode),
    };
  };
  const nodes = taskTree(context.tasks).map(toNode);
  return (
    <GroupBox label="タスク">
      {/* Tree は開いている枝を作るときにだけ受けるので、枝が増減したら作り直して開いて見せる。 */}
      {nodes.length ? <Tree key={`${context.id}:${branches.join()}`} nodes={nodes} defaultExpanded={branches} /> : <div class="context-empty">なし</div>}
    </GroupBox>
  );
};

const Docs = ({ ctx, context }: { ctx: Ctx; context: Context }) => {
  const docs = context.refs.filter((r) => r.kind === 'doc');
  const open = (id: string): void => {
    const ref = docs.find((r) => r.id === id);
    if (ref) ctx.host.open(ref.intent);
  };
  return (
    <GroupBox label="資料">
      {docs.length ? <ListBox items={docs.map((r) => ({ id: r.id, label: r.title, icon: '📄' }))} onSelect={open} /> : <div class="context-empty">なし</div>}
    </GroupBox>
  );
};

const View = ({ ctx }: { ctx: Ctx }) => {
  const list = useContexts(ctx);
  const [selected, setSelected] = useState(ctx.intent.context ?? '');
  /** この葉の Intent が指すコンテキスト。 */
  const [own, setOwn] = useState(selected);
  const context = useContext(ctx, selected);
  const [error, setError] = useState('');
  const titles = useTitles(ctx);
  const choose = (id: string): void => {
    setSelected(id);
    // 閉じているコンテキストを選んだだけの葉は、そのコンテキストの葉にしない。開き直すと、しまった葉のほうが戻る。
    if (list.find((c) => c.id === id)?.state === 'closed') return;
    setOwn(id);
    ctx.setIntent({ action: 'view', type: manifest.id, context: id });
  };
  const closed = context?.state === 'closed';
  return (
    <div class="context-main">
      <div class="context-head">
        <Select value={selected} options={contextOptions(list, selected)} onChange={choose} width="100%" />
        {context && !closed && <CloseButton ctx={ctx} id={context.id} fail={setError} />}
      </div>
      {error && <div class="context-error">{error}</div>}
      {closed ? (
        <Closed ctx={ctx} id={context.id} fail={setError} done={() => setSelected(own)} />
      ) : context ? (
        <div class="context-body">
          <Conversations sessions={ctx.host.sessions} members={context.members} />
          <Tasks context={context} titles={titles} />
          <Docs ctx={ctx} context={context} />
          <Links context={context} titles={titles} open={ctx.host.open} />
          <Notes context={context} titles={titles} />
        </div>
      ) : (
        <div class="context-empty">{selected ? '読み込み中' : 'コンテキストを選んでください'}</div>
      )}
    </div>
  );
};

export const contextApp: AppModule<typeof manifest, never> = {
  manifest,
  mount: (el, ctx) => {
    el.classList.add('context');
    render(
      <AppBoundary onError={ctx.fail}>
        <View ctx={ctx} />
      </AppBoundary>,
      el,
    );
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};
