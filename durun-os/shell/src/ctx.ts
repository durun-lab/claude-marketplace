// シェルの中で共有する値。木の写しはメインから届くたびに差し替わる。
import { appOf, type Boot, EMPTY_APP, type LayoutAction, type LayoutDoc } from '@durun-os/system';

/** doc はメインから届いた木。view は画面に描いている木で、ドラッグの間だけ組み替えた後の木になる。 */
export const shellState: { boot: Boot; doc: LayoutDoc; view: LayoutDoc } = { boot: undefined as unknown as Boot, doc: undefined as unknown as LayoutDoc, view: undefined as unknown as LayoutDoc };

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
