// 入力の部品。中身は素の HTML の要素なので、キーボードと読み上げは OS の振る舞いのまま使える。
import type { ComponentChildren } from 'preact';
import { onFieldKey } from './composing.ts';

type ButtonProps = {
  children: ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  /** Enter で押されるボタン。縁を太くする。 */
  primary?: boolean;
  /** 最小幅を外す。矢印などの短い文字に使う。 */
  compact?: boolean;
  type?: 'button' | 'submit';
};

export const Button = ({ children, onClick, disabled, title, primary, compact, type = 'button' }: ButtonProps) => (
  <button type={type} class={`ui-button${primary ? ' is-default' : ''}${compact ? ' is-compact' : ''}`} onClick={onClick} disabled={disabled} title={title}>
    {children}
  </button>
);

type ToggleProps = { label: ComponentChildren; checked: boolean; onChange?: (checked: boolean) => void; disabled?: boolean };

export const Checkbox = ({ label, checked, onChange, disabled }: ToggleProps) => (
  <label class="ui-check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange?.(e.currentTarget.checked)} />
    <span class="ui-check-box" aria-hidden="true" />
    <span>{label}</span>
  </label>
);

type RadioProps = { label: ComponentChildren; name: string; checked: boolean; onSelect?: () => void; disabled?: boolean };

export const Radio = ({ label, name, checked, onSelect, disabled }: RadioProps) => (
  <label class="ui-radio">
    <input type="radio" name={name} checked={checked} disabled={disabled} onChange={() => onSelect?.()} />
    <span class="ui-radio-box" aria-hidden="true" />
    <span>{label}</span>
  </label>
);

type TextInputProps = {
  value: string;
  onInput?: (value: string) => void;
  onEnter?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  width?: number | string;
  type?: 'text' | 'password' | 'search' | 'url';
};

export const TextInput = ({ value, onInput, onEnter, placeholder, disabled, readOnly, width, type = 'text' }: TextInputProps) => (
  <input
    class="ui-input"
    type={type}
    value={value}
    placeholder={placeholder}
    disabled={disabled}
    readOnly={readOnly}
    style={width === undefined ? undefined : { width }}
    onInput={(e) => onInput?.(e.currentTarget.value)}
    onKeyDown={(e) => onFieldKey(e, () => onEnter?.(e.currentTarget.value))}
  />
);

type TextAreaProps = { value: string; onInput?: (value: string) => void; rows?: number; placeholder?: string; disabled?: boolean };

export const TextArea = ({ value, onInput, rows = 4, placeholder, disabled }: TextAreaProps) => (
  <textarea class="ui-input ui-textarea" rows={rows} value={value} placeholder={placeholder} disabled={disabled} onInput={(e) => onInput?.(e.currentTarget.value)} />
);

export type SelectOption = { value: string; label: string };

type SelectProps = { value: string; options: SelectOption[]; onChange?: (value: string) => void; disabled?: boolean; width?: number | string };

export const Select = ({ value, options, onChange, disabled, width }: SelectProps) => (
  <select class="ui-select" value={value} disabled={disabled} style={width === undefined ? undefined : { width }} onChange={(e) => onChange?.(e.currentTarget.value)}>
    {options.map((o) => (
      <option key={o.value} value={o.value}>
        {o.label}
      </option>
    ))}
  </select>
);

type SliderProps = { value: number; min?: number; max?: number; step?: number; onInput?: (value: number) => void; disabled?: boolean };

export const Slider = ({ value, min = 0, max = 100, step = 1, onInput, disabled }: SliderProps) => (
  <input class="ui-slider" type="range" value={value} min={min} max={max} step={step} disabled={disabled} onInput={(e) => onInput?.(Number(e.currentTarget.value))} />
);

/** value は 0 から 1。 */
export const ProgressBar = ({ value, label }: { value: number; label?: string }) => {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div class="ui-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
      <div class="ui-progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
};

export const GroupBox = ({ label, children }: { label: ComponentChildren; children?: ComponentChildren }) => (
  <fieldset class="ui-group">
    <legend>{label}</legend>
    {children}
  </fieldset>
);

/** 子に重ねて、マウスが乗ったときに出す短い説明。 */
export const Tooltip = ({ text, children, shown }: { text: string; children: ComponentChildren; shown?: boolean }) => (
  <span class="ui-tip">
    {children}
    <span class={`ui-tooltip${shown ? ' is-shown' : ''}`} role="tooltip">
      {text}
    </span>
  </span>
);
