// 会話の見出し、操作、答えの場所、送信欄、新しい会話。操作の可否は can だけで決める。
import { type Account, Button, type Conversation, Select, type SettingsHost, type StartOptions, TextArea, TextInput, Toolbar, type ToolItem } from '@durun-os/sdk';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { QuestionForm } from './ask.tsx';
import { HANDOVER_HELP } from './handover.tsx';
import type { Sessions } from './hooks.ts';
import { accountLabel, hookDetail, hookLabel, MODEL_ALIASES, MODEL_OTHER, modelChoice, ownerLabel, PERMISSION_MODES, reasonOf, startOptions, stateLabel, whyNot } from './model.ts';

const newClientId = (): string => crypto.randomUUID();

type Fail = (message: string) => void;

/** 失敗は画面の 1 か所に出す。 */
const guarded = (fail: Fail, run: () => Promise<unknown>): void => {
  fail('');
  run().catch((e: Error) => fail(reasonOf(e)));
};

export const Head = ({ c, accounts }: { c: Conversation; accounts: Account[] }) => {
  const account = accountLabel(c, accounts);
  return (
    <div class="session-chat-head">
      <span class="session-chat-title">{c.title}</span>
      <span class="session-chat-chip" title={account.detail}>
        {account.text}
      </span>
      <span class="session-chat-chip">{stateLabel(c)}</span>
      <span class="session-chat-chip">{ownerLabel(c)}</span>
      <span class="session-chat-chip" title={hookDetail(c.hooks)}>
        フック {hookLabel(c.hooks)}
      </span>
      {c.reason && <span class="session-chat-reason">{c.reason}</span>}
    </div>
  );
};

export const Ops = ({ c, sessions, fail, review, handover }: { c: Conversation; sessions: Sessions; fail: Fail; review: () => void; handover: () => Promise<unknown> }) => {
  const op = (id: string, label: string, name: Parameters<typeof whyNot>[1], run: () => Promise<unknown>, help = label): ToolItem => {
    const no = whyNot(c, name);
    return { id, label, title: no ?? help, disabled: no !== undefined, onClick: () => guarded(fail, run) };
  };
  return (
    <Toolbar
      items={[
        // 狭い葉では列の後ろがはみ出して見えなくなるので、毎回使う「差分」を先頭に置く。
        { id: 'review', label: '差分', title: '作業フォルダの差分を隣に開く', onClick: review },
        'sep',
        op('interrupt', '中断', 'interrupt', () => sessions.interrupt(c.id)),
        op('resume', '再開', 'resume', () => sessions.resume(c.id)),
        'sep',
        op('compact', '圧縮', 'compact', () => sessions.compact(c.id)),
        op('clear', 'クリア', 'clear', () => sessions.clear(c.id)),
        op('fork', '分岐', 'fork', () => sessions.fork(c.id)),
        op('handover', '引き継ぐ', 'handover', handover, HANDOVER_HELP),
        'sep',
        op('adopt', '引き取る', 'adopt', () => sessions.adopt(c.id)),
        op('releaseTerminal', 'durun-os の端末で続ける', 'release', () => sessions.release(c.id, { to: 'terminal' })),
        op('release', 'OS の端末で続ける', 'release', () => sessions.release(c.id, { to: 'external' })),
      ]}
    />
  );
};

/** 人間の答えを待っているもの。答えは can.answer が真のときだけ出す。 */
export const PendingList = ({ c, sessions, fail }: { c: Conversation; sessions: Sessions; fail: Fail }) => {
  if (c.pending.length === 0) return null;
  const no = whyNot(c, 'answer');
  return (
    <div class="session-chat-pending">
      {c.pending.map((p) =>
        p.kind === 'permission' ? (
          <div key={p.id} class="session-chat-ask">
            <span class="session-chat-askname">{p.tool} の許可</span>
            <Button compact disabled={no !== undefined} title={no} onClick={() => guarded(fail, () => sessions.answer(c.id, p.id, { kind: 'permission', allow: true }))}>
              許す
            </Button>
            <Button compact disabled={no !== undefined} title={no} onClick={() => guarded(fail, () => sessions.answer(c.id, p.id, { kind: 'permission', allow: false }))}>
              断る
            </Button>
          </div>
        ) : (
          <QuestionForm key={p.id} id={p.id} questions={p.questions} disabled={no !== undefined} reason={no} onSubmit={(answers) => guarded(fail, () => sessions.answer(c.id, p.id, { kind: 'question', answers }))} />
        ),
      )}
    </div>
  );
};

/** can.send が偽なら入力欄を出さず、理由だけを出す。draft は書きかけの置き場所で、葉が次の会話に替わっても文を残す。 */
export const Composer = ({ c, sessions, draft }: { c: Conversation; sessions: Sessions; draft: { current: string } }) => {
  const [text, setText] = useState(draft.current);
  useEffect(() => void (draft.current = text), [text]);
  const [error, setError] = useState('');
  const no = whyNot(c, 'send');
  if (no !== undefined) return <div class="session-chat-nosend">{no}</div>;
  const send = (): void => {
    if (!text.trim()) return;
    setError('');
    sessions.send(c.id, { clientId: newClientId(), text }).then(() => setText(''), (e: Error) => setError(e.message));
  };
  return (
    <div class="session-chat-composer" onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && send()}>
      <TextArea value={text} onInput={setText} rows={3} placeholder="発言（Ctrl+Enter で送る）" />
      <div class="session-chat-composer-row">
        <span class="session-chat-error">{error}</span>
        <Button primary onClick={send} disabled={!text.trim()}>
          送る
        </Button>
      </div>
    </div>
  );
};

const modelOptions = [{ value: '', label: '既定' }, ...MODEL_ALIASES.map((m) => ({ value: m, label: m })), { value: MODEL_OTHER, label: 'その他' }];
const permissionOptions = PERMISSION_MODES.map((m) => ({ value: m.value, label: `${m.label}（${m.value}）` }));

const Field = ({ label, children }: { label: string; children: ComponentChildren }) => (
  <label class="session-chat-field">
    <span class="session-chat-fieldname">{label}</span>
    {children}
  </label>
);

/** 新しい会話の起動の項目。モデルと権限の初期値は設定の項目から取り、その場で選び替えても設定は書き換えない。 */
export const NewConversation = ({ cwd, setCwd, onStart, error, settings, accounts }: { cwd: string; setCwd: (v: string) => void; onStart: (o: StartOptions) => void; error: string; settings: SettingsHost; accounts: Account[] }) => {
  const [model, setModel] = useState(String(settings.get('session-chat.model') ?? ''));
  const [permissionMode, setPermissionMode] = useState(String(settings.get('session-chat.permissionMode') ?? 'default'));
  const [account, setAccount] = useState('default');
  const [other, setOther] = useState(modelChoice(model) === MODEL_OTHER);
  useEffect(
    () =>
      settings.onChange(() => {
        const m = String(settings.get('session-chat.model') ?? '');
        setModel(m);
        setOther(modelChoice(m) === MODEL_OTHER);
        setPermissionMode(String(settings.get('session-chat.permissionMode') ?? 'default'));
      }),
    [settings],
  );
  const accountOptions = accounts.length ? accounts.map((a) => ({ value: a.id, label: a.label })) : [{ value: 'default', label: '既定' }];
  const start = (): void => onStart(startOptions({ cwd, model, permissionMode, account }));
  const pickModel = (v: string): void => {
    setOther(v === MODEL_OTHER);
    setModel(v === MODEL_OTHER ? '' : v);
  };
  return (
    <div class="session-chat-new">
      <TextInput value={cwd} onInput={setCwd} onEnter={start} placeholder="作業フォルダ" />
      <Field label="モデル">
        <Select value={other ? MODEL_OTHER : modelChoice(model)} options={modelOptions} onChange={pickModel} />
      </Field>
      {other && <TextInput value={model} onInput={setModel} onEnter={start} placeholder="モデル名" />}
      <Field label="権限">
        <Select value={permissionMode} options={permissionOptions} onChange={setPermissionMode} />
      </Field>
      <Field label="アカウント">
        <Select value={account} options={accountOptions} onChange={setAccount} />
      </Field>
      <Button onClick={start} disabled={!cwd.trim()}>
        新しい会話
      </Button>
      {error && <div class="session-chat-error">{error}</div>}
    </div>
  );
};
