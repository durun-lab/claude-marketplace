// 割り当て 1 つの編集欄。コマンド、引数、入力、条件を、選んだ種類に合う部品で出す。
import { type BindableCommand, type Binding, Button, Checkbox, type CommandArg, GroupBox, type InputSpec, Select, TextInput } from '@durun-os/sdk';
import type { ComponentChildren } from 'preact';
import { commandTitle } from './bindingText.ts';
import { rowProps } from './fields.tsx';

type OnActive = (key: string | undefined) => void;

/** 編集欄の項目の名前と説明。説明は左の欄に出す。 */
export const BINDING_HELP = [
  { key: 'bindings.command', title: 'コマンド', help: '入力が届いたときに呼ぶコマンド。' },
  { key: 'bindings.args', title: '引数', help: 'コマンドに渡す値。「入力の値」にすると、つまみやフェーダーの位置を引数の範囲に合わせて渡す。' },
  { key: 'bindings.input', title: '入力', help: '「取り込み」を押すと、次に押したキーや動かした機器の入力が入る（Esc で中止）。MIDI と OSC は「入力機器」で有効にしておく。MIDI のチャンネルと機器は、空ならどれにも当たる。機器はポートの名前の一部でよい。' },
  { key: 'bindings.when', title: '条件', help: 'この式が真のときだけ効く。使える名前は inputFocus（入力欄にいる）、outerWindow（外へ出した窓）、desktopCount、desktopIndex。空ならいつも効く。' },
] as const;
type HelpKey = (typeof BINDING_HELP)[number]['key'];

/** 文字のキーを割り当てても入力欄で文字を打てるように、キーの割り当てだけは入力欄の外で効かせる。 */
const KEY_WHEN = '!inputFocus';
const blankInput: Record<string, InputSpec> = {
  key: { kind: 'key', key: '' },
  mouse: { kind: 'mouse', button: 'back' },
  midi: { kind: 'midi', msg: 'note', number: 0 },
  osc: { kind: 'osc', address: '/' },
};

export const newBinding = (command: string): Binding => ({ input: { kind: 'key', key: '' }, command, when: KEY_WHEN });

/** 入力を替える。条件は、既定のままなら新しい種類の既定に合わせる。値を渡せない入力では、値の受け手を外す。 */
export const withInput = (b: Binding, input: InputSpec): Binding => {
  const { when, valueArg, ...rest } = b;
  const isKey = input.kind === 'key';
  const wasDefault = (when ?? '') === (b.input.kind === 'key' ? KEY_WHEN : '');
  const nextWhen = b.input.kind !== input.kind && wasDefault ? (isKey ? KEY_WHEN : undefined) : when;
  const takesValue = input.kind === 'midi' || input.kind === 'osc';
  return { ...rest, input, ...(nextWhen ? { when: nextWhen } : {}), ...(valueArg && takesValue ? { valueArg } : {}) };
};

const Row = ({ id, label, onActive, children }: { id: HelpKey; label?: string; onActive: OnActive; children: ComponentChildren }) => (
  <div {...rowProps(id, onActive)}>
    <span class="control-panel-label is-short">{label ?? BINDING_HELP.find((h) => h.key === id)?.title}</span>
    <div class="control-panel-parts">{children}</div>
  </div>
);

/** 98 のスキンでは中身に合わせると文字が切れるので、選ぶ部品の幅を決める。 */
const KIND_WIDTH = 84;
const NUMBER_WIDTH = 48;
/** 空欄は値なしにする。数でない文字は受けない。 */
const NumberInput = ({ value, onChange }: { value: number | undefined; onChange: (v: number | undefined) => void }) => (
  <TextInput
    width={NUMBER_WIDTH}
    value={value === undefined ? '' : String(value)}
    onInput={(v) => {
      const t = v.trim();
      if (!t) onChange(undefined);
      else if (Number.isFinite(Number(t))) onChange(Number(t));
    }}
  />
);

const ArgInput = ({ arg, value, onChange }: { arg: CommandArg; value: unknown; onChange: (v: unknown) => void }) => {
  if (arg.type === 'boolean') return <Checkbox label="オン" checked={value === true} onChange={onChange} />;
  if (arg.type === 'number') return <NumberInput value={value as number | undefined} onChange={onChange} />;
  if (arg.enum) return <Select value={String(value ?? '')} options={[{ value: '', label: '' }, ...arg.enum.map((v) => ({ value: v, label: v }))]} onChange={(v) => onChange(v || undefined)} />;
  return <TextInput value={String(value ?? '')} onInput={(v) => onChange(v || undefined)} />;
};

type EditProps = { value: Binding; onChange: (b: Binding) => void };

const ArgRow = ({ arg, value, onChange, onActive }: EditProps & { arg: CommandArg; onActive: OnActive }) => {
  const live = value.valueArg === arg.name;
  const canLive = arg.type === 'number' && (value.input.kind === 'midi' || value.input.kind === 'osc');
  const setArg = (v: unknown): void => {
    const { [arg.name]: _old, ...args } = value.args ?? {};
    onChange({ ...value, args: v === undefined ? args : { ...args, [arg.name]: v } });
  };
  const setLive = (on: boolean): void => {
    const { valueArg: _old, ...rest } = value;
    const { [arg.name]: _fixed, ...args } = value.args ?? {};
    onChange(on ? { ...rest, args, valueArg: arg.name } : rest);
  };
  return (
    <Row id="bindings.args" label={arg.title ?? arg.name} onActive={onActive}>
      {!live && <ArgInput arg={arg} value={value.args?.[arg.name]} onChange={setArg} />}
      {arg.range && !live && <span>{`${arg.range[0]}〜${arg.range[1]}`}</span>}
      {canLive && <Checkbox label="入力の値" checked={live} onChange={setLive} />}
    </Row>
  );
};

const MidiInput = ({ input, onChange }: { input: Extract<InputSpec, { kind: 'midi' }>; onChange: (i: InputSpec) => void }) => {
  const { channel, device, ...base } = input;
  const set = (next: { channel?: number; device?: string }): void => {
    const m = { channel, device, ...next };
    onChange({ ...base, ...(m.channel === undefined ? {} : { channel: m.channel }), ...(m.device ? { device: m.device } : {}) });
  };
  return (
    <>
      <Select width={KIND_WIDTH} value={input.msg} options={[{ value: 'note', label: 'ノート' }, { value: 'cc', label: 'CC' }]} onChange={(msg) => onChange({ ...input, msg: msg as 'note' | 'cc' })} />
      <NumberInput value={input.number} onChange={(number) => onChange({ ...input, number: number ?? 0 })} />
      <span class="control-panel-pair">
        チャンネル
        <NumberInput value={channel} onChange={(v) => set({ channel: v })} />
      </span>
      <span class="control-panel-pair">
        機器
        <TextInput value={device ?? ''} onInput={(v) => set({ device: v })} width={150} />
      </span>
    </>
  );
};

const KINDS = [
  { value: 'key', label: 'キー' },
  { value: 'mouse', label: 'マウス' },
  { value: 'midi', label: 'MIDI' },
  { value: 'osc', label: 'OSC' },
];

const InputRow = ({ value, onChange, learning, onLearn, onActive }: EditProps & Pick<FormProps, 'learning' | 'onLearn' | 'onActive'>) => {
  const input = value.input;
  const set = (i: InputSpec): void => onChange(withInput(value, i));
  return (
    <Row id="bindings.input" onActive={onActive}>
      <Button onClick={onLearn}>{learning ? '中止' : '取り込み'}</Button>
      {learning && <span role="status">入力待ち</span>}
      <Select value={input.kind} options={KINDS} width={KIND_WIDTH} onChange={(kind) => set(blankInput[kind] as InputSpec)} />
      {input.kind === 'key' && <TextInput value={input.key} onInput={(key) => set({ kind: 'key', key })} placeholder="ctrl+alt+right" width={150} />}
      {input.kind === 'mouse' && <Select width={KIND_WIDTH} value={input.button} options={[{ value: 'back', label: '戻る' }, { value: 'forward', label: '進む' }]} onChange={(b) => set({ kind: 'mouse', button: b as 'back' | 'forward' })} />}
      {input.kind === 'midi' && <MidiInput input={input} onChange={set} />}
      {input.kind === 'osc' && <TextInput value={input.address} onInput={(address) => set({ kind: 'osc', address })} width={220} />}
    </Row>
  );
};

type FormProps = EditProps & {
  commands: readonly BindableCommand[];
  /** 保存できない理由。 */
  problem?: string;
  /** 同じ入力に当たる、ほかの割り当ての名前。 */
  conflicts: readonly string[];
  dirty: boolean;
  onSave: () => void;
  /** 次の入力を待っているか。 */
  learning: boolean;
  onLearn: () => void;
  onActive: OnActive;
};

export const BindingForm = ({ value, onChange, commands, problem, conflicts, dirty, onSave, learning, onLearn, onActive }: FormProps) => {
  const args = commands.find((c) => c.id === value.command)?.args ?? [];
  const options = commands.map((c) => ({ value: c.id, label: commandTitle(c) }));
  if (!commands.some((c) => c.id === value.command)) options.unshift({ value: value.command, label: value.command });
  const setCommand = (command: string): void => {
    const { args: _args, valueArg: _valueArg, ...rest } = value;
    onChange({ ...rest, command });
  };
  return (
    <GroupBox label="割り当て">
      <div class="control-panel-fields">
        <Row id="bindings.command" onActive={onActive}>
          <Select value={value.command} options={options} onChange={setCommand} />
        </Row>
        {args.map((a) => (
          <ArgRow key={a.name} arg={a} value={value} onChange={onChange} onActive={onActive} />
        ))}
        <InputRow value={value} onChange={onChange} learning={learning} onLearn={onLearn} onActive={onActive} />
        <Row id="bindings.when" onActive={onActive}>
          <TextInput
            value={value.when ?? ''}
            onInput={(when) => {
              const { when: _old, ...rest } = value;
              onChange(when ? { ...rest, when } : rest);
            }}
            width={220}
          />
        </Row>
        {conflicts.length > 0 && <div class="control-panel-conflict" role="status">{`同じ入力: ${conflicts.join('、')}`}</div>}
        <div class="control-panel-row">
          <Button primary disabled={!dirty || !!problem} onClick={onSave}>
            保存
          </Button>
          {dirty && problem && <span role="alert">{problem}</span>}
        </div>
      </div>
    </GroupBox>
  );
};
