// 設定の項目 1 つを、スキーマの型から部品にする。項目を足しても、ここを書き足さずに画面に出る。
// XP のプロパティのダイアログと同じく、名前と部品を 1 行に並べるだけにする。説明は行に書かず、操作した項目を onActive で知らせて左の欄に出す。
import { Checkbox, Radio, type SettingSchema, type SettingsHost, type SettingValue, Slider, TextInput } from '@durun-os/sdk';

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

type Props = { schema: SettingSchema; settings: SettingsHost; onActive: (key: string | undefined) => void };

/** 項目 1 つ。真偽はチェックボックスの文字が名前を兼ね、ほかは名前の後ろに部品を置く。フォーカスが入るか押すと、その項目を操作中として知らせる。 */
export const Field = ({ schema, settings, onActive }: Props) => {
  const value = settings.get(schema.key);
  const set = (v: SettingValue): void => settings.set(schema.key, v);
  const row = {
    class: 'control-panel-row',
    'data-key': schema.key,
    onFocusIn: () => onActive(schema.key),
    onPointerDown: () => onActive(schema.key),
    onFocusOut: (e: FocusEvent) => {
      if (!e.currentTarget || !(e.currentTarget as Node).contains(e.relatedTarget as Node | null)) onActive(undefined);
    },
  };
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
      {schema.type === 'string' && <TextInput value={String(value ?? '')} onInput={set} />}
    </div>
  );
};
