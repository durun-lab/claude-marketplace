// システム層とホストの間の約束。アプリには見せない。
import type { Intent, PaneView, Rect, SessionLite } from '@durun-os/sdk';

export type ContainerLayout = 'free' | 'split' | 'tabs' | 'grid';
/** free の子の矩形と重なり順。order は奥から手前の順。 */
export type FreeProps = { rects: Record<string, Rect>; order: string[]; minimized?: string[]; maximized?: string };
export type SplitProps = { dir: 'row' | 'column'; ratios: number[] };
export type TabsProps = { active: string };
export type GridProps = { cols: number };
export type ContainerProps = FreeProps | SplitProps | TabsProps | GridProps;

export type LeafNode = { id: string; kind: 'leaf'; app: string; intent: Intent };
export type ContainerNode = {
  id: string;
  kind: 'container';
  layout: ContainerLayout;
  props: ContainerProps;
  children: string[];
  /** 並べ方を切り替えたとき、前の並べ方の props を残す。戻したときに矩形や比率を戻すため（i3 と同じく子は保つ）。 */
  memo?: Partial<Record<ContainerLayout, ContainerProps>>;
};
export type LayoutNode = LeafNode | ContainerNode;

/** 仮想デスクトップ。木の根を 1 つずつ持つ。 */
export type Workspace = { id: string; name: string; rootId: string };

export type LayoutDoc = {
  version: 2;
  /** OS のウィンドウ。どのデスクトップを出しているかを持つ。 */
  windows: { bounds: Rect; workspace: string }[];
  workspaces: Workspace[];
  nodes: Record<string, LayoutNode>;
};

/** アプリを選んでいない葉。シェルがアプリの選び手を出す（Blender の、枠と中身の種類を分ける考え）。 */
export const EMPTY_APP = 'empty';

export type Zone = 'left' | 'right' | 'top' | 'bottom' | 'center';

/** ノードを置く先。 */
export type Place =
  | { kind: 'float'; parent: string; rect: Rect }
  | { kind: 'dock'; target: string; zone: Zone }
  | { kind: 'append'; parent: string };


/** 木の変更は全部これを通す。保存、セッションからの操作、undo を同じ入口にするため（Wave Terminal、FlexLayout）。 */
export type LayoutAction =
  | { type: 'move'; parent: string; child: string; rect: Rect }
  | { type: 'raise'; parent: string; child: string }
  | { type: 'ratios'; parent: string; ratios: number[] }
  | { type: 'open'; app: string; intent: Intent; to: Place }
  | { type: 'relocate'; node: string; to: Place }
  | { type: 'close'; node: string }
  | { type: 'intent'; leaf: string; intent: Intent }
  | { type: 'setApp'; leaf: string; app: string; intent: Intent }
  | { type: 'relayout'; node: string; layout: ContainerLayout; dir?: SplitProps['dir'] }
  | { type: 'activeTab'; parent: string; child: string }
  | { type: 'gridCols'; parent: string; cols: number }
  | { type: 'minimize'; parent: string; child: string; on: boolean }
  | { type: 'maximize'; parent: string; child: string; on: boolean }
  | { type: 'tile'; parent: string; area: Rect; how: 'cascade' | 'align' }
  | { type: 'rects'; parent: string; rects: Record<string, Rect> }
  /** いくつかのアクションを順に当て、undo では 1 回で戻す。 */
  | { type: 'batch'; actions: LayoutAction[] }
  | { type: 'ws/add'; name: string }
  | { type: 'ws/switch'; id: string }
  | { type: 'ws/rename'; id: string; name: string }
  | { type: 'ws/remove'; id: string }
  | { type: 'ws/duplicate'; id: string }
  | { type: 'ws/send'; node: string; id: string }
  | { type: 'undo' }
  | { type: 'redo' };

export type ServerStatus = { base: string; state: 'connected' | 'no-token' | 'unsupported' | 'offline' };

export type History = { canUndo: boolean; canRedo: boolean };

export type Boot = {
  doc: LayoutDoc;
  states: Record<string, { version: number; value: unknown }>;
  serverBase: string;
  /** 互換のアプリが包む、いまのダッシュボードの画面の URL。 */
  legacyBase: string;
  startedAt: number;
};

export type Metrics = { startupMs?: number; switchMs?: number; memoryMb: number; processes: number };

/** ホストが画面に渡す窓口。Electron では preload が contextBridge で載せる。 */
export type ShellApi = {
  boot: () => Promise<Boot>;
  dispatch: (action: LayoutAction) => void;
  onLayout: (fn: (doc: LayoutDoc, history: History) => void) => void;
  saveState: (leafId: string, version: number, value: unknown) => void;
  sessions: () => Promise<SessionLite[]>;
  ready: () => void;
  reportSwitch: (ms: number) => void;
  onMetrics: (fn: (m: Metrics) => void) => void;
  onServer: (fn: (s: ServerStatus) => void) => void;
  pane: {
    place: (paneId: string, rect: Rect) => void;
    /** 画像に替えて隠す。重なりやドラッグの間に使う（VS Code の方式）。 */
    freeze: (paneId: string) => Promise<string>;
    navigate: (paneId: string, url: string) => void;
    history: (paneId: string, op: 'back' | 'forward' | 'reload') => void;
    lend: (paneId: string, sessionId: string, sessionName: string, minutes: number) => void;
    revoke: (paneId: string) => void;
    onView: (fn: (v: PaneView) => void) => void;
    /** 今の状態を onView に流し直してもらう。葉を開き直したときに使う。 */
    hello: (paneId: string) => void;
  };
};
