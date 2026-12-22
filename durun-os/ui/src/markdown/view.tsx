// 読んだ Markdown を Preact の要素に組む。本文は会話が書いた信頼できない内容なので、文字と属性の値としてだけ渡す。
import { Component, type ComponentChildren, createContext } from 'preact';
import { useContext, useMemo, useRef } from 'preact/hooks';
import type { Inline } from './inline.ts';
import { type Align, type Block, createMarkdownReader, type ListItem } from './blocks.ts';

type OpenUrl = (url: string) => void;
const OpenContext = createContext<OpenUrl>(() => undefined);

/** 文の途中で折り返すので、button の LinkButton ではなく a で出す。移動はせず、押したら葉で開く。 */
const Link = ({ href, children }: { href: string; children: ComponentChildren }) => {
  const open = useContext(OpenContext);
  const onClick = (e: MouseEvent): void => {
    e.preventDefault();
    open(href);
  };
  return (
    <a class="ui-md-link" href={href} title={href} onClick={onClick}>
      {children}
    </a>
  );
};

const InlineView = ({ node }: { node: Inline }) => {
  switch (node.type) {
    case 'text':
      return <>{node.text}</>;
    case 'code':
      return <code>{node.text}</code>;
    case 'br':
      return <br />;
    case 'link':
      return (
        <>
          <Link href={node.href}>
            <Inlines nodes={node.children} />
          </Link>
          {node.host && <span class="ui-md-link-host">（{node.host}）</span>}
        </>
      );
    default: {
      const Tag = node.type;
      return (
        <Tag>
          <Inlines nodes={node.children} />
        </Tag>
      );
    }
  }
};

const Inlines = ({ nodes }: { nodes: Inline[] }) => (
  <>
    {nodes.map((n, i) => (
      <InlineView key={i} node={n} />
    ))}
  </>
);

const Item = ({ item }: { item: ListItem }) => (
  <li class={item.checked === undefined ? undefined : 'ui-md-task'}>
    {item.checked !== undefined && <input type="checkbox" checked={item.checked} disabled />}
    <Blocks blocks={item.blocks} />
  </li>
);

const Table = ({ block }: { block: Extract<Block, { type: 'table' }> }) => {
  const style = (i: number): { textAlign: Exclude<Align, undefined> } | undefined => {
    const align = block.align[i];
    return align && { textAlign: align };
  };
  return (
    <div class="ui-md-table">
      <table>
        <thead>
          <tr>
            {block.head.map((c, i) => (
              <th key={i} style={style(i)}>
                <Inlines nodes={c} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r}>
              {row.map((c, i) => (
                <td key={i} style={style(i)}>
                  <Inlines nodes={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const BlockView = ({ block }: { block: Block }) => {
  switch (block.type) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1';
      return (
        <Tag>
          <Inlines nodes={block.children} />
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p>
          <Inlines nodes={block.children} />
        </p>
      );
    case 'code':
      return (
        <pre>
          <code>{block.text}</code>
        </pre>
      );
    case 'quote':
      return (
        <blockquote>
          <Blocks blocks={block.blocks} />
        </blockquote>
      );
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag class={block.loose ? 'is-loose' : undefined} {...(block.ordered ? { start: block.start } : {})}>
          {block.items.map((item, i) => (
            <Item key={i} item={item} />
          ))}
        </Tag>
      );
    }
    case 'table':
      return <Table block={block} />;
    case 'rule':
      return <hr />;
  }
};

/** 本文を文字のまま出す。why は、整形を選んだのに原文を出している訳。 */
export const MarkdownSource = ({ body, why }: { body: string; why?: string }) => (
  <>
    {why && <div class="ui-md-note">{why}</div>}
    <div class="ui-md-source">{body}</div>
  </>
);

const Blocks = ({ blocks }: { blocks: Block[] }) => (
  <>
    {blocks.map((b, i) => (
      <BlockView key={i} block={b} />
    ))}
  </>
);

/** 読み手は変わらない塊に前と同じ物を返すので、書き途中の返答でも、変わった塊だけを描き直す。 */
class TopBlock extends Component<{ block: Block }> {
  shouldComponentUpdate(next: { block: Block }): boolean {
    return next.block !== this.props.block;
  }

  render({ block }: { block: Block }) {
    return <BlockView block={block} />;
  }
}

export type MarkdownViewProps = {
  body: string;
  /** リンクを押したときに URL を渡す先。 */
  open: OpenUrl;
  /** 本文がまだ書き途中のとき。 */
  live?: boolean;
  /** 会話の中に並べる小さな見出しと、周りと同じ行間にする。 */
  compact?: boolean;
};

const Rendered = ({ body, open, live, compact }: MarkdownViewProps) => {
  const reader = useRef<ReturnType<typeof createMarkdownReader>>();
  const blocks = useMemo(() => (reader.current ??= createMarkdownReader())(body, live), [body, live]);
  if (!blocks) return <MarkdownSource body={body} why="長いため、原文を表示しています" />;
  return (
    <OpenContext.Provider value={open}>
      <div class={`ui-md${compact ? ' is-compact' : ''}`}>
        {blocks.map((b, i) => (
          <TopBlock key={i} block={b} />
        ))}
      </div>
    </OpenContext.Provider>
  );
};

/**
 * 本文を整形して描く。限りを超えた本文は、訳を添えて原文で出す。
 * 描画の例外はここで受けて原文に替える。葉ごと止めると、原文への切り替えも押せなくなるため。
 */
export class MarkdownView extends Component<MarkdownViewProps, { failed?: string }> {
  componentDidCatch(): void {
    this.setState({ failed: this.props.body });
  }

  render(props: MarkdownViewProps, { failed }: { failed?: string }) {
    return failed === props.body ? <MarkdownSource body={props.body} why="整形できないため、原文を表示しています" /> : <Rendered {...props} />;
  }
}
