// 設定の項目 1 つを、スキーマの型から部品にする。項目を足しても、ここを書き足さずに画面に出る。
import { Checkbox, GroupBox, LinkButton, Radio, type SettingSchema, type SettingsHost, type SettingValue, Slider, TextInput } from '@durun-os/sdk';

type FieldProps = { schema: SettingSchema; value: SettingValue | undefined; set: (v: SettingValue) => void };

const EnumField = ({ schema, value, set }: FieldProps & { schema: { type: 'enum' } }) => (
  <div class="control-panel-options" role="radiogroup" aria-label={schema.title}>
    {schema.options.map((o) => (
      <Radio
        key={o.value}
        name={schema.key}
        checked={o.value === value}
        onSelect={() => set(o.value)}
        label={
          <>
            {o.label}
            {o.description && <small class="control-panel-note"> {o.description}</small>}
          </>
        }
      />
    ))}
  </div>
);

const NumberField = ({ schema, value, set }: FieldProps & { schema: { type: 'number' } }) => (
  <div class="control-panel-number">
    <Slider min={schema.min} max={schema.max} step={schema.step ?? 1} value={Number(value)} onInput={set} />
    <output>{String(value)}</output>
  </div>
);

const Control = (p: FieldProps) => {
  switch (p.schema.type) {
    case 'enum':
      return <EnumField {...p} schema={p.schema} />;
    case 'number':
      return <NumberField {...p} schema={p.schema} />;
    case 'string':
      return <TextInput value={String(p.value ?? '')} onInput={p.set} />;
    case 'boolean':
      return <Checkbox label="有効にする" checked={p.value === true} onChange={p.set} />;
  }
};

/** 項目 1 つ。名前をグループの見出しにし、説明・部品・「既定に戻す」を中に並べる。 */
export const Field = ({ schema, settings }: { schema: SettingSchema; settings: SettingsHost }) => {
  const value = settings.get(schema.key);
  const set = (v: SettingValue): void => settings.set(schema.key, v);
  return (
    <div data-key={schema.key}>
      <GroupBox label={schema.title}>
        <div class="control-panel-field">
          {schema.description && <p class="control-panel-note">{schema.description}</p>}
          <Control schema={schema} value={value} set={set} />
          {settings.changed(schema.key) && <LinkButton onClick={() => settings.reset(schema.key)}>既定に戻す</LinkButton>}
        </div>
      </GroupBox>
    </div>
  );
};
