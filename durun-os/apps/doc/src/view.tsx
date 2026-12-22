// 読んだ Markdown を Preact の要素に組む。本文は会話が書いた信頼できない内容なので、文字と属性の値としてだけ渡す。
import { Component, type ComponentChildren, createContext } from 'preact';
import { useContext, useMemo } from 'preact/hooks';
import type { Inline } from './inline.ts';
import { type Align, type Block, type ListItem, parseMarkdown } from './markdown.ts';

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
    <a class="doc-link" href={href} title={href} onClick={onClick}>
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
          {node.host && <span class="doc-link-host">（{node.host}）</span>}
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
  <li class={item.checked === undefined ? undefined : 'doc-task'}>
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
    <div class="doc-table">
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
export const Source = ({ body, why }: { body: string; why?: string }) => (
  <>
    {why && <div class="doc-note">{why}</div>}
    <div class="doc-source">{body}</div>
  </>
);

const Blocks = ({ blocks }: { blocks: Block[] }) => (
  <>
    {blocks.map((b, i) => (
      <BlockView key={i} block={b} />
    ))}
  </>
);

const Rendered = ({ body, open }: { body: string; open: OpenUrl }) => {
  const blocks = useMemo(() => parseMarkdown(body), [body]);
  if (!blocks) return <Source body={body} why="長いため、原文を表示しています" />;
  return (
    <OpenContext.Provider value={open}>
      <div class="doc-md">
        <Blocks blocks={blocks} />
      </div>
    </OpenContext.Provider>
  );
};

type ViewProps = { body: string; open: OpenUrl };

/**
 * 本文を整形して描く。限りを超えた本文は、訳を添えて原文で出す。リンクを押すと open に URL を渡す。
 * 描画の例外はここで受けて原文に替える。葉ごと止めると、原文への切り替えも押せなくなるため。
 */
export class MarkdownView extends Component<ViewProps, { failed?: string }> {
  componentDidCatch(): void {
    this.setState({ failed: this.props.body });
  }

  render({ body, open }: ViewProps, { failed }: { failed?: string }) {
    return failed === body ? <Source body={body} why="整形できないため、原文を表示しています" /> : <Rendered body={body} open={open} />;
  }
}
