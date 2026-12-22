// 使用量の写しと、画面に出す行。持ち主はサーバーで、ここは届いた値を区分ごとの行に直すだけ。
import type { Account, AccountId, AccountsPatch, ResourceWatcher, UsageWindow, UsageWindowName } from '@durun-os/sdk';

type Resources = { watch: (resource: string, w: ResourceWatcher<unknown, unknown>) => void };

const HOUR_MS = 3_600_000;
/** 区分の表示名と長さ。戻る時刻を聞けていない値は、この長さを過ぎたら前の枠のものとして出さない。 */
const WINDOWS: readonly { name: UsageWindowName; label: string; lengthMs: number }[] = [
  { name: 'fiveHour', label: '5 時間', lengthMs: 5 * HOUR_MS },
  { name: 'sevenDay', label: '7 日', lengthMs: 7 * 24 * HOUR_MS },
];

export type UsageRow = UsageWindow & { name: UsageWindowName; label: string; /** この時刻を過ぎたら出さない。 */ expiresAt: number };
export type AccountUsage = { id: AccountId; label: string; rows: UsageRow[] };

/** 今も有効な値だけを返す。値の無いアカウントは入れない。 */
export const usageOf = (accounts: Account[], now: number): AccountUsage[] =>
  accounts.flatMap((a) => {
    const rows = WINDOWS.flatMap(({ name, label, lengthMs }) => {
      const w = a.usage?.[name];
      const expiresAt = w && (w.resetsAt ?? w.seenAt + lengthMs);
      return w && expiresAt !== undefined && expiresAt > now ? [{ ...w, name, label, expiresAt }] : [];
    });
    return rows.length ? [{ id: a.id, label: a.label, rows }] : [];
  });

/** 使った割合の百分率。聞けていなければ undefined。 */
export const usedPercent = (w: UsageWindow): number | undefined => (w.utilization === undefined ? undefined : Math.round(w.utilization * 100));

export const followAccounts = (resources: Resources, onList: (list: Account[]) => void): void => {
  let list: Account[] = [];
  const publish = (next: Account[]): void => onList((list = next));
  resources.watch('accounts', {
    snapshot: (v) => publish(v as Account[]),
    delta: (p) => {
      const patch = p as AccountsPatch;
      const upsert = new Map(patch.upsert.map((a) => [a.id, a]));
      const kept = list.filter((a) => !patch.remove.includes(a.id)).map((a) => upsert.get(a.id) ?? a);
      publish([...kept, ...patch.upsert.filter((a) => !list.some((k) => k.id === a.id))]);
    },
  });
};
