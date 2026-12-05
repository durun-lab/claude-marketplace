// 設定の項目 1 つを、スキーマの型から部品にする。項目を足しても、ここを書き足さずに画面に出る。
import type { SettingSchema, SettingsHost, SettingValue } from '@durun-os/sdk';

type FieldProps = { schema: SettingSchema; value: SettingValue | undefined; set: (v: SettingValue) => void };

const EnumField = ({ schema, value, set }: FieldProps & { schema: { type: 'enum' } }) => (
  <div class="control-panel-options" role="radiogroup" aria-label={schema.title}>
    {schema.options.map((o) => (
      <label key={o.value} class={`control-panel-option${o.value === value ? ' on' : ''}`}>
        <input type="radio" name={schema.key} checked={o.value === value} onChange={() => set(o.value)} />
        <span class="control-panel-option-label">{o.label}</span>
        {o.description && <small>{o.description}</small>}
      </label>
    ))}
  </div>
);

const NumberField = ({ schema, value, set }: FieldProps & { schema: { type: 'number' } }) => (
  <div class="control-panel-number">
    <input type="range" min={schema.min} max={schema.max} step={schema.step ?? 'any'} value={Number(value)} onChange={(e) => set(Number(e.currentTarget.value))} />
    <output>{String(value)}</output>
  </div>
);

const StringField = ({ value, set }: FieldProps) => (
  <input class="control-panel-text" defaultValue={String(value ?? '')} onChange={(e) => set(e.currentTarget.value)} />
);

const Control = (p: FieldProps) => {
  switch (p.schema.type) {
    case 'enum':
      return <EnumField {...p} schema={p.schema} />;
    case 'number':
      return <NumberField {...p} schema={p.schema} />;
    case 'string':
      return <StringField {...p} />;
    case 'boolean':
      return null;
  }
};

/** 項目 1 つ。真偽はチェックボックスに名前を添え、ほかは名前を見出しにして部品を下に置く。 */
export const Field = ({ schema, settings }: { schema: SettingSchema; settings: SettingsHost }) => {
  const value = settings.get(schema.key);
  const set = (v: SettingValue): void => settings.set(schema.key, v);
  return (
    <div class="control-panel-field" data-key={schema.key}>
      {schema.type === 'boolean' ? (
        <label class="control-panel-check">
          <input type="checkbox" checked={value === true} onChange={(e) => set(e.currentTarget.checked)} />
          <span class="control-panel-field-title">{schema.title}</span>
        </label>
      ) : (
        <div class="control-panel-field-title">{schema.title}</div>
      )}
      {schema.description && <p class="control-panel-desc">{schema.description}</p>}
      <Control schema={schema} value={value} set={set} />
      {settings.changed(schema.key) && (
        <button type="button" class="control-panel-link" onClick={() => settings.reset(schema.key)}>
          既定に戻す
        </button>
      )}
    </div>
  );
};
