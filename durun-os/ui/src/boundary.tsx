import { Component, type ComponentChildren } from 'preact';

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
