// エクスプローラー型の窓の部品。アドレス欄・左の作業ウィンドウ・アイコンの一覧・見出し・リンクを、class を書かずに組める形にする。
import type { ComponentChildren } from 'preact';

/** 「アドレス」の見出しと、読むだけの欄。 */
export const AddressBar = ({ label, value }: { label: string; value: string }) => (
  <div class="ui-address">
    <span>{label}</span>
    <input class="ui-input ui-address-field" readOnly value={value} aria-label={label} />
  </div>
);

/** 窓の本体と、左に並べる作業ウィンドウを横に並べる枠。 */
export const SplitView = ({ side, children }: { side?: ComponentChildren; children: ComponentChildren }) => (
  <div class="ui-splitview">
    {side && <aside class="ui-taskpane">{side}</aside>}
    <main class="ui-viewpane">{children}</main>
  </div>
);

export const TaskBox = ({ title, children }: { title: ComponentChildren; children: ComponentChildren }) => (
  <section class="ui-taskbox">
    <div class="ui-taskbox-head">{title}</div>
    <div class="ui-taskbox-body">{children}</div>
  </section>
);

/** 文章の中に置く、下線つきのリンク。ボタンの意味を持つので button で出す。 */
export const LinkButton = ({ children, onClick, disabled }: { children: ComponentChildren; onClick?: () => void; disabled?: boolean }) => (
  <button type="button" class="ui-link" disabled={disabled} onClick={onClick}>
    {children}
  </button>
);

export const Heading = ({ icon, children, level = 1 }: { icon?: ComponentChildren; children: ComponentChildren; level?: 1 | 2 }) => {
  const Tag = level === 1 ? 'h1' : 'h2';
  return (
    <Tag class={`ui-heading is-h${level}`}>
      {icon !== undefined && <span class="ui-heading-icon">{icon}</span>} {children}
    </Tag>
  );
};

export const IconGrid = ({ children }: { children: ComponentChildren }) => <div class="ui-icons">{children}</div>;

type IconItemProps = { icon: ComponentChildren; label: string; description?: string; onClick?: () => void };

/** アイコン 1 つ。98 は絵の下に名前だけ、XP は絵の右に名前と説明を出す（スキンが描き分ける）。 */
export const IconItem = ({ icon, label, description, onClick }: IconItemProps) => (
  <button type="button" class="ui-icon-item" title={description} onClick={onClick}>
    <span class="ui-icon-glyph" aria-hidden="true">
      {icon}
    </span>
    <span class="ui-icon-text">
      <span class="ui-icon-label">{label}</span>
      {description && <small>{description}</small>}
    </span>
  </button>
);
