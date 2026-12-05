// 葉の休み方の状態機械。DOM を持たず、時計を差し替えられるので、時間が絡む判定を単体で試せる。
import type { LeafCounts } from './types.ts';

/** active は見えている。hidden は DOM を残して止めている。suspended は dispose して保存値だけを残す。failed は例外で止まり、再読み込みを待つ。 */
export type Phase = 'active' | 'hidden' | 'suspended' | 'failed';

/** 裏に回ってから suspended に落とすまでの既定の時間。Android がキャッシュしたプロセスを数分で手放すのに倣う。 */
export const DEFAULT_SUSPEND_AFTER_MS = 5 * 60_000;

type Entry = { app: string; phase: Phase; since: number };

export type LifecycleOptions = {
  now: () => number;
  suspendAfterMs: number;
  /** 真なら、そのアプリの葉は落とさない（マニフェストの keepAlive）。 */
  keepAlive: (app: string) => boolean;
  /** 真なら、その葉は今は落とさない（セッションに貸しているペイン）。 */
  pinned: (leafId: string) => boolean;
};

export const createLifecycle = (opts: LifecycleOptions) => {
  const entries = new Map<string, Entry>();
  const set = (id: string, phase: Phase): void => {
    const e = entries.get(id);
    if (e && e.phase !== phase) {
      e.phase = phase;
      e.since = opts.now();
    }
  };
  return {
    track: (id: string, app: string): void => void entries.set(id, { app, phase: 'active', since: opts.now() }),
    forget: (id: string): void => void entries.delete(id),
    phaseOf: (id: string): Phase | undefined => entries.get(id)?.phase,
    /** 失敗した葉は、再読み込みを押すまで見え方が変わらない。 */
    show: (id: string): void => {
      if (entries.get(id)?.phase !== 'failed') set(id, 'active');
    },
    hide: (id: string): void => {
      if (entries.get(id)?.phase === 'active') set(id, 'hidden');
    },
    suspended: (id: string): void => set(id, 'suspended'),
    fail: (id: string): void => set(id, 'failed'),
    recovered: (id: string): void => {
      if (entries.get(id)?.phase === 'failed') set(id, 'active');
    },
    /** イベントや購読を配ってよい葉か。見えている葉だけが起きている。 */
    isAwake: (id: string): boolean => entries.get(id)?.phase === 'active',
    /** 落としてよい葉。貸しているペインは数え直し、貸し出しが終わった時点から待つ。 */
    due: (): string[] => {
      const now = opts.now();
      const out: string[] = [];
      for (const [id, e] of entries) {
        if (e.phase !== 'hidden' || opts.keepAlive(e.app)) continue;
        if (opts.pinned(id)) {
          e.since = now;
          continue;
        }
        if (now - e.since >= opts.suspendAfterMs) out.push(id);
      }
      return out;
    },
    counts: (): LeafCounts => {
      const c: LeafCounts = { active: 0, hidden: 0, suspended: 0, failed: 0 };
      for (const e of entries.values()) c[e.phase]++;
      return c;
    },
  };
};
