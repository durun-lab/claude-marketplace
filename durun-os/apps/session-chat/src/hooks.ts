// 画面が読む資源の購読。購読は外せないので、会話を替えたら前の会話の差分は捨てる。
import type { Account, Conversation, Item, SessionsControl, SessionsHost } from '@durun-os/sdk';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { applyAccounts, applyHistory, applyList, prependOlder } from './model.ts';

export type Sessions = SessionsHost & SessionsControl;

const OLDER_PAGE = 50;

export const useConversations = (sessions: Sessions): Conversation[] => {
  const [list, setList] = useState<Conversation[]>([]);
  useEffect(() => sessions.watch({ snapshot: (v) => setList(v), delta: (p) => setList((l) => applyList(l, p)) }), []);
  return list;
};

export const useAccounts = (sessions: Sessions): Account[] => {
  const [list, setList] = useState<Account[]>([]);
  useEffect(() => sessions.accounts.watch({ snapshot: (v) => setList(v), delta: (p) => setList((l) => applyAccounts(l, p)) }), []);
  return list;
};

export type History ={ items: Item[]; hasMore: boolean; loading: boolean; loadOlder: () => void; error: string };

export const useHistory = (sessions: Sessions, id: string): History => {
  const [items, setItems] = useState<Item[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const current = useRef(id);
  useEffect(() => {
    current.current = id;
    setItems([]);
    setHasMore(false);
    setError('');
    if (!id) return;
    sessions.history.watch(id, {
      snapshot: (v) => {
        if (current.current !== id) return;
        setItems(v.items);
        setHasMore(v.hasMore);
      },
      delta: (p) => current.current === id && setItems((l) => applyHistory(l, p)),
    });
  }, [id]);
  const before = items[0]?.seq;
  const loadOlder = useCallback((): void => {
    if (loading || before === undefined) return;
    setLoading(true);
    sessions.history.page(id, { before, limit: OLDER_PAGE }).then(
      (page) => {
        if (current.current !== id) return;
        setItems((l) => prependOlder(l, page.items));
        setHasMore(page.hasMore);
        setLoading(false);
      },
      (e: Error) => {
        setError(e.message);
        setLoading(false);
      },
    );
  }, [id, loading, before]);
  return { items, hasMore, loading, loadOlder, error };
};
