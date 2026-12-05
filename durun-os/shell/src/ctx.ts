// シェルの中で共有する値。木の写しはメインから届くたびに差し替わる。
import { useEffect, useState } from 'preact/hooks';
import { activeWorkspace, appOf, type Boot, EMPTY_APP, type LayoutAction, type LayoutDoc, onSettings, setting } from '@durun-os/system';

/** 設定の値を読み、変わったら描き直す。 */
export const useSetting = (key: string) => {
  const [v, setV] = useState(() => setting(key));
  useEffect(() => onSettings(() => setV(setting(key))), [key]);
  return v;
};

/** doc はメインから届いた木。view は画面に描いている木で、ドラッグの間だけ組み替えた後の木になる。 */
export const shellState: { boot: Boot; doc: LayoutDoc; view: LayoutDoc } = { boot: undefined as unknown as Boot, doc: undefined as unknown as LayoutDoc, view: undefined as unknown as LayoutDoc };

/** この画面が外へ出した窓なら、その id。 */
export const outerWin = (): string | undefined => shellState.boot?.winId;

/** この画面が描く根。外へ出した窓ならその窓の根、ホストの窓なら今のデスクトップの根。窓がもう無ければ undefined。 */
export const rootOf = (doc: LayoutDoc): string | undefined => {
  const id = outerWin();
  return id ? doc.outer?.find((o) => o.id === id)?.rootId : activeWorkspace(doc).rootId;
};

/** この画面が生かしておく葉の根。ホストの窓は、ほかのデスクトップの葉も置き場で生かしておく。 */
export const keptRoots = (doc: LayoutDoc): string[] => {
  const id = outerWin();
  if (!id) return doc.workspaces.map((w) => w.rootId);
  const r = rootOf(doc);
  return r ? [r] : [];
};

let previewListener: ((d: LayoutDoc | undefined) => void) | undefined;
export const onPreview = (fn: (d: LayoutDoc | undefined) => void): void => {
  previewListener = fn;
};
/** ドラッグの間、組み替えた後の木を描かせる。undefined で、メインから届いた木に戻す。 */
export const setPreview = (d: LayoutDoc | undefined): void => {
  shellState.view = d ?? shellState.doc;
  previewListener?.(d);
};

export const dispatch = (a: LayoutAction): void => window.shell.dispatch(a);

/** 葉の切り替えを押した時刻。木が届いて描き終えたら、かかった時間を測る。 */
export const switchClock: { started?: number } = {};
export const markSwitch = (): void => {
  switchClock.started = performance.now();
};

const LOCK_KEY = 'durun-os:locked';
export const isLocked = (): boolean => document.body.dataset.locked === '1';
export const setLocked = (on: boolean): void => {
  document.body.dataset.locked = on ? '1' : '0';
  localStorage.setItem(LOCK_KEY, on ? '1' : '0');
};
export const restoreLock = (): void => setLocked(localStorage.getItem(LOCK_KEY) === '1');

export const leafTitle = (app: string): { icon: string; title: string } => {
  if (app === EMPTY_APP) return { icon: '▫', title: '空き' };
  const m = appOf(app)?.manifest;
  return { icon: m?.icon ?? '?', title: m?.title ?? app };
};

const TITLE_LIMIT = 3;

/** 枠の見出し。葉ならアプリの名前、枝なら中の葉の名前を並べる。 */
export const titleOf = (doc: LayoutDoc, id: string): string => {
  const n = doc.nodes[id];
  if (!n) return '';
  if (n.kind === 'leaf') return leafTitle(n.app).title;
  const names: string[] = [];
  const walk = (k: string): void => {
    const c = doc.nodes[k];
    if (c?.kind === 'leaf') names.push(leafTitle(c.app).title);
    else c?.children.forEach(walk);
  };
  walk(id);
  return names.length > TITLE_LIMIT ? `${names.slice(0, TITLE_LIMIT).join('・')} ほか ${names.length - TITLE_LIMIT}` : names.join('・') || '空の枠';
};

export const iconOf = (doc: LayoutDoc, id: string): string => {
  const n = doc.nodes[id];
  if (n?.kind === 'leaf') return leafTitle(n.app).icon;
  return '▦';
};
