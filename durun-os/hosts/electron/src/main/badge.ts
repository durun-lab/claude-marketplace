// OS のタスクバーと Dock に出す印。OS ごとの差はここに閉じ、ほかのメインのコードは plan と apply だけを使う。
// Windows は重ねるアイコンと進捗（Windows Terminal が OSC 9;4 で出すのと同じ）、macOS は Dock のバッジ、Linux はバッジの数。
import type { AttentionSummary } from '@durun-os/system/attention';

export type BadgePlan = { overlay: boolean; progress: boolean; count: number };

export const badgePlan = (s: AttentionSummary): BadgePlan => ({ overlay: s.waiting > 0, progress: s.working > 0, count: s.needs });

/** Electron の窓と app のうち、印に使う口。テストは偽物を渡す。 */
export type BadgeTarget = {
  setOverlayIcon: (on: boolean, description: string) => void;
  setProgress: (on: boolean) => void;
  setDockBadge: (text: string) => void;
  setBadgeCount: (n: number) => void;
};

export const applyBadge = (os: NodeJS.Platform, t: BadgeTarget, p: BadgePlan): void => {
  t.setProgress(p.progress);
  if (os === 'win32') t.setOverlayIcon(p.overlay, '答え待ち');
  else if (os === 'darwin') t.setDockBadge(p.count ? String(p.count) : '');
  else t.setBadgeCount(p.count);
};

const SIZE = 16;
const RADIUS = 7.5;
/** XP の警告の黄色に寄せた、重ねるアイコンの地の色（BGRA の順）。 */
const FILL = [0x00, 0xb4, 0xf5, 0xff];
const MARK = [0xff, 0xff, 0xff, 0xff];

/** 重ねるアイコンの 16px の BGRA。画像のファイルを持たずに、丸に「!」を描く。 */
export const overlayBitmap = (): Buffer => {
  const buf = Buffer.alloc(SIZE * SIZE * 4);
  const c = (SIZE - 1) / 2;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (Math.hypot(x - c, y - c) > RADIUS) continue;
      const bar = (x === 7 || x === 8) && ((y >= 3 && y <= 9) || y === 11 || y === 12);
      buf.set(bar ? MARK : FILL, (y * SIZE + x) * 4);
    }
  }
  return buf;
};

export const OVERLAY_SIZE = SIZE;
