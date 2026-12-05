// 部品。見た目は ui/src/style.css が持ち、アプリは class を書かずにこの部品を使う。
import './style.css';
import { Component, type ComponentChildren } from 'preact';

type ButtonProps = { children: ComponentChildren; onClick?: () => void; disabled?: boolean; title?: string };

export const Button = ({ children, onClick, disabled, title }: ButtonProps) => (
  <button type="button" class="btn" onClick={onClick} disabled={disabled} title={title}>
    {children}
  </button>
);

type BoundaryProps = { onError: (error: unknown) => void; children: ComponentChildren };

/** アプリの view を包む。Preact は描画中の例外を境界のコンポーネントでしか捕まえられないので、捕まえてシステムへ渡す。 */
export class AppBoundary extends Component<BoundaryProps> {
  componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  render() {
    return this.props.children;
  }
}
