// 部品。見た目は ui/src/style.css が持ち、アプリは class を書かずにこの部品を使う。
import './style.css';
import type { ComponentChildren } from 'preact';

type ButtonProps = { children: ComponentChildren; onClick?: () => void; disabled?: boolean; title?: string };

export const Button = ({ children, onClick, disabled, title }: ButtonProps) => (
  <button type="button" class="btn" onClick={onClick} disabled={disabled} title={title}>
    {children}
  </button>
);
