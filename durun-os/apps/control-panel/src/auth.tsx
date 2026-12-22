// 認証情報の項目。秘密の登録・削除と、アプリへの許可の取り消し。値は入力のときだけ画面を通り、一覧には出さない。
import { useEffect, useState } from 'preact/hooks';
import { type AuthGrant, type AuthHost, type AuthManage, type AuthSnapshot, Button, Heading, TextInput } from '@durun-os/sdk';

type Props = { auth: AuthHost & AuthManage };

const EMPTY = { provider: '', origin: '', header: '', value: '' };
const NO_SNAPSHOT: AuthSnapshot = { secrets: [], grants: [] };

const useSnapshot = (auth: AuthManage): AuthSnapshot => {
  const [snap, setSnap] = useState(NO_SNAPSHOT);
  useEffect(() => {
    const load = (): void => void auth.list().then(setSnap, () => undefined);
    load();
    return auth.onChange(load);
  }, []);
  return snap;
};

export const AuthSection = ({ auth }: Props) => {
  const snap = useSnapshot(auth);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState('');
  const field = (key: keyof typeof EMPTY) => (v: string) => setForm((f) => ({ ...f, [key]: v }));
  const run = (op: Promise<void>): void => void op.then(() => setError(''), (e: Error) => setError(e.message));

  const add = (): void => {
    const header = form.header.trim();
    // Authorization 以外のヘッダーは、値をそのまま付ける。
    const input = { origins: [form.origin.trim()], value: form.value, ...(header ? { header, prefix: '' } : {}) };
    run(auth.setSecret(form.provider.trim(), input).then(() => setForm(EMPTY)));
  };

  return (
    <div class="control-panel-fields">
      <Heading level={2}>登録</Heading>
      {snap.secrets.map((s) => (
        <div key={s.provider} class="control-panel-row" data-secret={s.provider}>
          <span class="control-panel-label">{s.provider}</span>
          <span class="control-panel-grow">{s.origins.join(' ')}</span>
          <Button compact onClick={() => run(auth.removeSecret(s.provider))}>削除</Button>
        </div>
      ))}
      <div class="control-panel-row">
        <span class="control-panel-label">名前</span>
        <TextInput value={form.provider} onInput={field('provider')} />
      </div>
      <div class="control-panel-row">
        <span class="control-panel-label">送り先</span>
        <TextInput value={form.origin} onInput={field('origin')} placeholder="https://api.example.com" />
      </div>
      <div class="control-panel-row">
        <span class="control-panel-label">ヘッダー</span>
        <TextInput value={form.header} onInput={field('header')} placeholder="Authorization" />
      </div>
      <div class="control-panel-row">
        <span class="control-panel-label">値</span>
        <TextInput type="password" value={form.value} onInput={field('value')} />
      </div>
      <div class="control-panel-row">
        <Button primary onClick={add} disabled={!form.provider.trim() || !form.origin.trim() || !form.value}>
          登録
        </Button>
        <span role="alert">
          {error}
        </span>
      </div>
      <Heading level={2}>許可</Heading>
      {snap.grants.map((g: AuthGrant) => (
        <div key={`${g.app}/${g.provider}/${g.scope}`} class="control-panel-row">
          <span class="control-panel-label">{g.app}</span>
          <span class="control-panel-grow">
            {g.provider} / {g.scope}
          </span>
          <Button compact onClick={() => run(auth.revoke(g))}>取り消し</Button>
        </div>
      ))}
    </div>
  );
};
