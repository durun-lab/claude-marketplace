/** 開く要求。葉はこれと小さな保存値から開き直す（iOS の scene と同じ）。 */
export type Intent = { action: 'view'; type: string; target?: string };

export type Rect = { x: number; y: number; width: number; height: number };

export type ContainerLayout = 'free' | 'split';
/** free の子の矩形と重なり順。order は奥から手前の順。 */
export type FreeProps = { rects: Record<string, Rect>; order: string[] };
export type SplitProps = { dir: 'row' | 'column'; ratios: number[] };

export type LayoutNode =
  | { id: string; kind: 'leaf'; app: string; intent: Intent }
  | { id: string; kind: 'container'; layout: ContainerLayout; props: FreeProps | SplitProps; children: string[] };

export type LayoutDoc = {
  version: 1;
  windows: { rootId: string; bounds: Rect }[];
  nodes: Record<string, LayoutNode>;
};

/** 木の変更は全部これを通す。保存、セッションからの操作、undo を同じ入口にするため（Wave Terminal、FlexLayout）。 */
export type LayoutAction =
  | { type: 'move'; parent: string; child: string; rect: Rect }
  | { type: 'raise'; parent: string; child: string }
  | { type: 'ratios'; parent: string; ratios: number[] }
  | { type: 'open'; parent: string; app: string; intent: Intent; rect: Rect }
  | { type: 'close'; parent: string; child: string }
  | { type: 'intent'; leaf: string; intent: Intent };

export type SessionLite = { id: string; name: string; status: string };

export type Lease = { sessionId: string; sessionName: string; expiresAt: number };

export type PaneView = {
  paneId: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  lease?: Lease;
  /** エージェントが今操作しているメソッド。 */
  agentDoing?: string;
};

export type ServerStatus = { base: string; state: 'connected' | 'no-token' | 'unsupported' | 'offline' };

export type Boot = {
  doc: LayoutDoc;
  states: Record<string, { version: number; value: unknown }>;
  serverBase: string;
  startedAt: number;
};

export type Metrics = { startupMs?: number; switchMs?: number; memoryMb: number; processes: number };

/** preload が contextBridge で画面に渡す窓口。 */
export type ShellApi = {
  boot: () => Promise<Boot>;
  dispatch: (action: LayoutAction) => void;
  onLayout: (fn: (doc: LayoutDoc) => void) => void;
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
