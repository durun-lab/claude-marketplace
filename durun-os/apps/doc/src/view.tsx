// 読んだ Markdown を Preact の要素に組む。本文は会話が書いた信頼できない内容なので、文字と属性の値としてだけ渡す。
import { type ComponentChildren, createContext } from 'preact';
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
        <Link href={node.href}>
          <Inlines nodes={node.children} />
        </Link>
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

const Blocks = ({ blocks }: { blocks: Block[] }) => (
  <>
    {blocks.map((b, i) => (
      <BlockView key={i} block={b} />
    ))}
  </>
);

/** 資料の本文を整形して描く。リンクを押すと open に URL を渡す。 */
export const MarkdownView = ({ body, open }: { body: string; open: OpenUrl }) => {
  const blocks = useMemo(() => parseMarkdown(body), [body]);
  return (
    <OpenContext.Provider value={open}>
      <div class="doc-md">
        <Blocks blocks={blocks} />
      </div>
    </OpenContext.Provider>
  );
};
