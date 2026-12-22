// 履歴の 1 項目。本文は常に出し、思考とツールは畳み、compact と clear は区切りにする。
import type { Item, Part } from '@durun-os/sdk';
import { visibleText } from '@durun-os/sdk/text';
import type { ComponentChildren } from 'preact';
import { attachmentLabel } from './attachmentModel.ts';
import { inputSummary } from './model.ts';

const WHO: Record<Item['kind'], string> = { user: 'あなた', assistant: 'Claude', tool: 'ツール', compact: '要約', clear: '区切り', notice: '知らせ', account: 'アカウント', unknown: '読めない行' };

const SENDER: Record<string, string> = { app: 'アプリ', agent: 'エージェント', workflow: 'ワークフロー' };

const PartView = ({ part }: { part: Part }) => {
  if (part.type === 'text') return <div class="session-chat-text">{part.text}</div>;
  if (part.type === 'thinking') {
    return (
      <details class="session-chat-fold">
        <summary>思考</summary>
        <div class="session-chat-text">{part.text}</div>
      </details>
    );
  }
  if (part.type === 'toolUse') {
    return (
      <details class="session-chat-fold">
        <summary>
          <b>{visibleText(part.name)}</b> {inputSummary(part.input)}
        </summary>
        <pre class="session-chat-pre">{visibleText(JSON.stringify(part.input, null, 2) ?? '')}</pre>
      </details>
    );
  }
  if (part.type === 'toolResult') {
    return (
      <details class={`session-chat-fold${part.isError ? ' session-chat-failed' : ''}`}>
        <summary>{part.isError ? '結果（失敗）' : '結果'}</summary>
        <pre class="session-chat-pre">{part.text}</pre>
      </details>
    );
  }
  if (part.type === 'attachment') {
    return (
      <span class="session-chat-chip session-chat-sent" title={part.mediaType}>
        添付 {attachmentLabel(part)}
      </span>
    );
  }
  return <div class="session-chat-unreadable">{part.label}</div>;
};

/** 区切りの項目。要約は中身を開いて読める。 */
const Divider = ({ item }: { item: Item }) => (
  <details class="session-chat-divider">
    <summary>{WHO[item.kind]}</summary>
    {item.parts.map((p, i) => (
      <PartView key={i} part={p} />
    ))}
  </details>
);

/** action は見出しの右に、children は本文の下に出す。 */
export const ItemView = ({ item, action, children }: { item: Item; action?: ComponentChildren; children?: ComponentChildren }) => {
  if (item.kind === 'compact' || item.kind === 'clear') return <Divider item={item} />;
  const sender = item.kind === 'user' && item.sender ? SENDER[item.sender.kind] : undefined;
  return (
    <div class={`session-chat-item session-chat-${item.kind}${item.draft ? ' session-chat-draft' : ''}`}>
      <div class="session-chat-who">
        {WHO[item.kind]}
        {sender && ` · ${sender}`}
        {item.subagent && ` · ${item.subagent}`}
        {item.draft && ' · 書き途中'}
        {item.branches ? ` · 枝 ${item.branches}` : ''}
        {action}
      </div>
      <div class="session-chat-body">
        {item.parts.map((p, i) => (
          <PartView key={i} part={p} />
        ))}
      </div>
      {children}
    </div>
  );
};
