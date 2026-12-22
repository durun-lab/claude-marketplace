// 設定の項目 1 つを、スキーマの型から部品にする。項目を足しても、ここを書き足さずに画面に出る。
// XP のプロパティのダイアログと同じく、名前と部品を 1 行に並べるだけにする。説明は行に書かず、操作した項目を onActive で知らせて左の欄に出す。
import { useRef, useState } from 'preact/hooks';
import { Button, Checkbox, Radio, type SettingSchema, type SettingsHost, type SettingValue, Slider, TextInput } from '@durun-os/sdk';

const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';

type FieldProps = { schema: SettingSchema; value: SettingValue | undefined; set: (v: SettingValue) => void };

const EnumField = ({ schema, value, set }: FieldProps & { schema: { type: 'enum' } }) => (
  <div class="control-panel-options" role="radiogroup" aria-label={schema.title}>
    {schema.options.map((o) => (
      <Radio key={o.value} name={schema.key} checked={o.value === value} onSelect={() => set(o.value)} label={o.label} />
    ))}
  </div>
);

const NumberField = ({ schema, value, set }: FieldProps & { schema: { type: 'number' } }) => (
  <div class="control-panel-number">
    <Slider min={schema.min} max={schema.max} step={schema.step ?? 1} value={Number(value)} onInput={set} />
    <output>
      {String(value)}
      {schema.unit && <span class="control-panel-unit"> {schema.unit}</span>}
    </output>
  </div>
);

/** 文字の項目。打っている途中の値で動かないよう、Enter を押すか欄を離れたときに書く。 */
const StringField = ({ value, set }: FieldProps) => {
  const [draft, setDraft] = useState<string | undefined>();
  const saved = String(value ?? '');
  const commit = (): void => {
    if (draft !== undefined && draft !== saved) set(draft);
    setDraft(undefined);
  };
  return (
    <div class="control-panel-grow" onFocusOut={commit}>
      <TextInput value={draft ?? saved} onInput={setDraft} onEnter={commit} />
    </div>
  );
};

/** 画像の項目。見本と、選ぶボタン、外すボタンを並べる。 */
const ImageField = ({ schema, settings }: { schema: SettingSchema; settings: SettingsHost }) => {
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState('');
  const [failed, setFailed] = useState(false);
  const fetchUrl = async (): Promise<void> => {
    const ok = await settings.setImageUrl(schema.key, address.trim());
    setFailed(!ok);
    if (ok) setAddress('');
  };
  const url = settings.imageUrl(schema.key);
  const pick = (e: Event): void => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    // 同じファイルを選び直しても変更が届くよう、選んだことを忘れさせる。
    input.value = '';
    if (file) void settings.setImage(schema.key, file);
  };
  return (
    <div class="control-panel-image">
      <div class="control-panel-preview" style={url ? { backgroundImage: `url("${url}")` } : undefined} role="img" aria-label={url ? '選んだ画像' : 'なし'} />
      <input ref={input} type="file" accept={IMAGE_ACCEPT} onChange={pick} hidden />
      <Button onClick={() => input.current?.click()}>参照...</Button>
      <Button disabled={!url} onClick={() => settings.reset(schema.key)}>なし</Button>
      <div class="control-panel-url" aria-invalid={failed}>
        <TextInput value={address} onInput={setAddress} onEnter={() => void fetchUrl()} placeholder="https://" />
        <Button disabled={!address.trim()} onClick={() => void fetchUrl()}>取得</Button>
        {failed && <span role="alert">取得できません</span>}
      </div>
    </div>
  );
};

type Props = { schema: SettingSchema; settings: SettingsHost; onActive: (key: string | undefined) => void };

/** 項目の行。フォーカスが入るか押すと、その項目を操作中として知らせる。 */
export const rowProps = (key: string, onActive: (key: string | undefined) => void) => ({
  class: 'control-panel-row',
  'data-key': key,
  onFocusIn: () => onActive(key),
  onPointerDown: () => onActive(key),
  onFocusOut: (e: FocusEvent) => {
    if (!e.currentTarget || !(e.currentTarget as Node).contains(e.relatedTarget as Node | null)) onActive(undefined);
  },
});

/** 項目 1 つ。真偽はチェックボックスの文字が名前を兼ね、ほかは名前の後ろに部品を置く。 */
export const Field = ({ schema, settings, onActive }: Props) => {
  const value = settings.get(schema.key);
  const set = (v: SettingValue): void => settings.set(schema.key, v);
  const row = rowProps(schema.key, onActive);
  if (schema.type === 'boolean') {
    return (
      <div {...row}>
        <Checkbox label={schema.title} checked={value === true} onChange={set} />
      </div>
    );
  }
  return (
    <div {...row}>
      <span class="control-panel-label">{schema.title}</span>
      {schema.type === 'enum' && <EnumField schema={schema} value={value} set={set} />}
      {schema.type === 'number' && <NumberField schema={schema} value={value} set={set} />}
      {schema.type === 'image' && <ImageField schema={schema} settings={settings} />}
      {schema.type === 'string' && <StringField schema={schema} value={value} set={set} />}
    </div>
  );
};
