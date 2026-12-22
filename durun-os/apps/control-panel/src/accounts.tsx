// アカウントの分野。一覧で行を選び、足す・ログイン・外すを下のボタンでする（割り当ての分野と同じ形）。
// ログインは durun-os の端末の claude に任せ、この画面は認証情報を受け取らない。
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { type Account, type AddAccountOptions, Button, type Conversation, Dialog, type Intent, type SessionsControl, type SessionsHost, TextInput } from '@durun-os/sdk';
import { applyAccounts, applyConversations, identityText, loginText, nameProblem, nextStep, removedText, removeLines, usageText, usersOf, whyNotRemove } from './accountsModel.ts';
import { rowProps } from './fields.tsx';

type OnActive = (key: string | undefined) => void;
type Props = { sessions: SessionsHost & SessionsControl; open: (intent: Intent) => void; onActive: OnActive };

/** 左の欄に出す説明。 */
export const ACCOUNT_HELP = [
  { key: 'accounts.label', title: '名前', help: '会話を始めるときやアカウントを替えるときに選ぶ名前。' },
  { key: 'accounts.group', title: '区分', help: '仕事や個人など。区分の違うアカウントへ会話を替えるときは、確認を挟む。空でもよい。' },
] as const;

const COLUMNS = ['名前', '区分', '身元', 'ログイン', '使用量'];

const useAccounts = (sessions: SessionsHost): Account[] => {
  const [list, setList] = useState<Account[]>([]);
  useEffect(() => sessions.accounts.watch({ snapshot: (v) => setList(v), delta: (p) => setList((l) => applyAccounts(l, p)) }), []);
  return list;
};

const useConversations = (sessions: SessionsHost): Conversation[] => {
  const [list, setList] = useState<Conversation[]>([]);
  useEffect(() => sessions.watch({ snapshot: (v) => setList(v), delta: (p) => setList((l) => applyConversations(l, p)) }), []);
  return list;
};

const cellsOf = (a: Account): string[] => [a.label, a.group ?? '—', identityText(a), loginText(a), usageText(a, Date.now())];

const List = ({ accounts, selected, onSelect }: { accounts: Account[]; selected: string; onSelect: (id: string) => void }) => (
  <div class="ui-list control-panel-table control-panel-accounts">
    <div class="control-panel-scroll" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.id} data-account={a.id} class={a.id === selected ? 'is-selected' : ''} aria-selected={a.id === selected} onClick={() => onSelect(a.id)}>
              {cellsOf(a).map((text, i) => (
                <td key={COLUMNS[i]} title={text}>
                  {text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

const Row = ({ index, onActive, children }: { index: number; onActive: OnActive; children: ComponentChildren }) => (
  <div {...rowProps(ACCOUNT_HELP[index].key, onActive)}>
    <span class="control-panel-label is-short">{ACCOUNT_HELP[index].title}</span>
    {children}
  </div>
);

const AddForm = ({ accounts, busy, onAdd, onCancel, onActive }: { accounts: Account[]; busy: boolean; onAdd: (o: AddAccountOptions) => void; onCancel: () => void; onActive: OnActive }) => {
  const [label, setLabel] = useState('');
  const [group, setGroup] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector('input')?.focus(), []);
  const problem = nameProblem(label, accounts);
  const ready = label.trim() !== '' && !problem && !busy;
  const add = (): void => {
    if (ready) onAdd({ label: label.trim(), kind: 'profile', ...(group.trim() ? { group: group.trim() } : {}) });
  };
  return (
    <div class="control-panel-fields" ref={box} role="group" aria-label="アカウントの追加">
      <Row index={0} onActive={onActive}>
        <TextInput value={label} onInput={setLabel} onEnter={add} width={220} />
      </Row>
      <Row index={1} onActive={onActive}>
        <TextInput value={group} onInput={setGroup} onEnter={add} width={220} />
      </Row>
      {problem && <div role="alert">{problem}</div>}
      <div class="control-panel-buttons">
        <Button primary disabled={!ready} onClick={add}>
          追加する
        </Button>
        <Button onClick={onCancel}>やめる</Button>
      </div>
    </div>
  );
};

/** 戻せない操作なので、既定のボタンは「やめる」にする。 */
const RemoveDialog = ({ lines, onAnswer }: { lines: string[]; onAnswer: (ok: boolean) => void }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector<HTMLElement>('.is-default')?.focus(), []);
  return (
    <div class="control-panel-modal" ref={box} onKeyDown={(e) => e.key === 'Escape' && onAnswer(false)}>
      <Dialog title="アカウントを外す確認" onClose={() => onAnswer(false)} buttons={[{ label: '外す', onClick: () => onAnswer(true) }, { label: 'やめる', primary: true, onClick: () => onAnswer(false) }]}>
        {lines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </Dialog>
    </div>
  );
};

export const AccountsSection = ({ sessions, open, onActive }: Props) => {
  const accounts = useAccounts(sessions);
  const conversations = useConversations(sessions);
  const [selected, setSelected] = useState('default');
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<Account>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const account = accounts.find((a) => a.id === selected);
  const users = usersOf(conversations, selected);
  const no = account && whyNotRemove(account, users.active);

  const run = async (op: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await op();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const add = (o: AddAccountOptions): void =>
    void run(async () => {
      const a = await sessions.addAccount(o);
      setAdding(false);
      setSelected(a.id);
    });
  const login = (a: Account): void => void run(async () => open({ action: 'view', type: 'terminal', target: (await sessions.loginAccount(a.id)).id }));
  const answer = (ok: boolean): void => {
    const a = asking;
    setAsking(undefined);
    if (ok && a) void run(async () => {
      const { left } = await sessions.removeAccount(a.id);
      setSelected('default');
      setNote(removedText(a, left));
    });
  };
  return (
    <div class="control-panel-fields">
      <List accounts={accounts} selected={selected} onSelect={(id) => (setSelected(id), setNote(''))} />
      <div class="control-panel-buttons">
        <Button disabled={busy || adding} onClick={() => setAdding(true)}>
          追加
        </Button>
        <Button disabled={busy || account?.kind !== 'profile'} title="このアカウントの claude を durun-os の端末で開く。/login も /logout もそこで打つ" onClick={() => account && login(account)}>
          {account?.login === 'open' ? '端末を表示' : 'ログイン'}
        </Button>
        <Button disabled={busy || !account || no !== undefined} title={no} onClick={() => setAsking(account)}>
          外す
        </Button>
      </div>
      {error && (
        <div class="control-panel-error" role="alert">
          {error}
        </div>
      )}
      {note && <div role="status">{note}</div>}
      {adding && <AddForm accounts={accounts} busy={busy} onAdd={add} onCancel={() => setAdding(false)} onActive={onActive} />}
      {!adding && !note && account && (
        <div class="control-panel-next">
          <div>{nextStep(account)}</div>
          {account.kind !== 'default' && no && <div>{no}</div>}
        </div>
      )}
      {asking && <RemoveDialog lines={removeLines(asking, users.away)} onAnswer={answer} />}
    </div>
  );
};
