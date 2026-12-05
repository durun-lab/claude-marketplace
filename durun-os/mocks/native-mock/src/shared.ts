/** 重なりの扱い。A はスクリーンショット差し替え、B は何もしない、C は子ウィンドウ。 */
export type OverlayMode = 'A' | 'B' | 'C';
export type OverlayKind = 'menu' | 'dialog';

export type Rect = { x: number; y: number; width: number; height: number };

export type TabInfo = { id: number; title: string; url: string; canGoBack: boolean; canGoForward: boolean; loading: boolean };
export type TabsState = { tabs: TabInfo[]; activeId: number };

export type SessionLite = { id: string; name: string; status: string; messages: { role: 'user' | 'assistant'; text: string }[] };

export type Metrics = { startupMs: number; memoryMb: number; processes: number };

/** 子ウィンドウから本体のレンダラーへ返す操作。 */
export type OverlayAction = 'close' | 'notify' | 'open-dialog' | 'ok' | 'cancel' | 'open-url';

export type DebugCommand = { mode?: OverlayMode; open?: 'menu' | 'dialog' | 'none' };

/** レンダラーに公開する API（preload で contextBridge に載せる）。 */
export type MockApi = {
  getSessions: () => Promise<{ sessions: SessionLite[]; live: boolean }>;
  browser: {
    setBounds: (rect: Rect) => void;
    setVisible: (visible: boolean) => void;
    newTab: (url?: string) => Promise<void>;
    select: (id: number) => void;
    close: (id: number) => void;
    navigate: (url: string) => void;
    back: () => void;
    forward: () => void;
    reload: () => void;
    capture: () => Promise<string>;
    onTabs: (fn: (s: TabsState) => void) => void;
  };
  overlay: {
    show: (kind: OverlayKind) => void;
    hide: () => void;
    onAction: (fn: (a: OverlayAction) => void) => void;
    sendAction: (a: OverlayAction) => void;
    onShow: (fn: (kind: OverlayKind) => void) => void;
    ready: () => void;
  };
  notify: (sessionId: string, name: string) => void;
  onSelectSession: (fn: (id: string) => void) => void;
  onMetrics: (fn: (m: Metrics) => void) => void;
  onAgentBusy: (fn: (busy: boolean) => void) => void;
  /** agent-demo が CDP 経由で呼ぶ。 */
  agentBusy: (busy: boolean) => void;
  onDebug: (fn: (cmd: DebugCommand) => void) => void;
};
