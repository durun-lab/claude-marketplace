// 通知領域の使用量。アカウントごとの 5 時間と 7 日を出す。聞けた値が 1 つも無い間は何も出さない。
import { useEffect, useState } from 'preact/hooks';
import { GroupBox, ProgressBar } from '@durun-os/sdk';
import type { Account } from '@durun-os/sdk';
import { type AccountUsage, type UsageRow, usageOf, usedPercent, watchAccounts } from '@durun-os/system';

/** setTimeout が待てる上限。 */
const MAX_DELAY_MS = 2_147_483_647;

let accounts: Account[] = [];
let watching = false;
const listeners = new Set<() => void>();

const useUsage = (): AccountUsage[] => {
  const [, setTick] = useState(0);
  const redraw = (): void => setTick((n) => n + 1);
  useEffect(() => {
    listeners.add(redraw);
    if (!watching) {
      watching = true;
      watchAccounts((next) => {
        accounts = next;
        for (const fn of listeners) fn();
      });
    }
    redraw();
    return () => void listeners.delete(redraw);
  }, []);
  const usage = usageOf(accounts, Date.now());
  // 枠が明ける時刻に描き直し、前の枠の値を残さない。
  const next = Math.min(...usage.flatMap((a) => a.rows.map((r) => r.expiresAt)));
  useEffect(() => {
    if (!Number.isFinite(next)) return undefined;
    const t = setTimeout(redraw, Math.min(MAX_DELAY_MS, next - Date.now()));
    return () => clearTimeout(t);
  }, [next]);
  return usage;
};

/** 今日なら時刻だけ、ほかの日は月日を添える。 */
const when = (at: number): string => {
  const d = new Date(at);
  const time = d.toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

const percentText = (r: UsageRow): string => {
  if (r.reached) return '上限';
  const pct = usedPercent(r);
  return pct === undefined ? '—' : `${pct}%`;
};

/** ボタンに出す、いちばん逼迫している値。 */
const summary = (usage: AccountUsage[]): string => {
  const rows = usage.flatMap((a) => a.rows);
  if (rows.some((r) => r.reached)) return '使用量 上限';
  const known = rows.flatMap((r) => usedPercent(r) ?? []);
  return known.length ? `使用量 ${Math.max(...known)}%` : '使用量';
};

const Row = ({ row }: { row: UsageRow }) => (
  <tr>
    <th scope="row">{row.label}</th>
    <td class="usage-meter">{row.utilization !== undefined && <ProgressBar value={row.utilization} label={row.label} />}</td>
    <td class="usage-num">{percentText(row)}</td>
    <td>{row.resetsAt === undefined ? '—' : when(row.resetsAt)}</td>
    <td>{when(row.seenAt)}</td>
  </tr>
);

const Panel = ({ usage }: { usage: AccountUsage[] }) => (
  <div class="usage-panel" data-overlay onPointerDown={(e) => e.stopPropagation()}>
    {usage.map((a) => (
      <GroupBox key={a.id} label={a.label}>
        <table>
          <thead>
            <tr>
              <th />
              <th />
              <th>使用率</th>
              <th>リセット</th>
              <th>時点</th>
            </tr>
          </thead>
          <tbody>
            {a.rows.map((r) => (
              <Row key={r.name} row={r} />
            ))}
          </tbody>
        </table>
      </GroupBox>
    ))}
  </div>
);

export const UsageTray = () => {
  const usage = useUsage();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const close = (): void => setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  if (!usage.length) return null;
  return (
    <>
      <button type="button" class={`tray-btn usage-btn${open ? ' on' : ''}`} aria-expanded={open} onPointerDown={(e) => e.stopPropagation()} onClick={() => setOpen(!open)}>
        {summary(usage)}
      </button>
      {open && <Panel usage={usage} />}
    </>
  );
};
