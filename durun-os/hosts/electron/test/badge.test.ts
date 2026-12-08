import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBadge, badgePlan, type BadgeTarget, OVERLAY_SIZE, overlayBitmap } from '../src/main/badge.ts';

const recorder = () => {
  const calls: unknown[][] = [];
  const t: BadgeTarget = {
    setOverlayIcon: (...a) => void calls.push(['overlay', ...a]),
    setProgress: (...a) => void calls.push(['progress', ...a]),
    setDockBadge: (...a) => void calls.push(['dock', ...a]),
    setBadgeCount: (...a) => void calls.push(['count', ...a]),
  };
  return { t, calls };
};

const plan = badgePlan({ working: 1, waiting: 1, alert: 2, needs: 2 });

test('作業中は進捗、答え待ちは重ねるアイコンかバッジ。OS ごとに口を分ける', () => {
  assert.deepEqual(plan, { overlay: true, progress: true, count: 2 });
  const win = recorder();
  applyBadge('win32', win.t, plan);
  assert.deepEqual(win.calls, [['progress', true], ['overlay', true, '答え待ち']]);
  const mac = recorder();
  applyBadge('darwin', mac.t, plan);
  assert.deepEqual(mac.calls, [['progress', true], ['dock', '2']]);
  const linux = recorder();
  applyBadge('linux', linux.t, badgePlan({ working: 0, waiting: 0, alert: 0, needs: 0 }));
  assert.deepEqual(linux.calls, [['progress', false], ['count', 0]]);
});

test('重ねるアイコンは 16px の BGRA で、角は透明、真ん中は塗る', () => {
  const buf = overlayBitmap();
  assert.equal(buf.length, OVERLAY_SIZE * OVERLAY_SIZE * 4);
  assert.equal(buf[3], 0);
  const mid = (8 * OVERLAY_SIZE + 3) * 4;
  assert.equal(buf[mid + 3], 0xff);
});
