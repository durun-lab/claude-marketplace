// 割り当ての上書きの画面側の写し。メインから届いた表を割り当て表へ入れ、書くときは表を丸ごとメインへ送る。
import type { BindableCommand, Binding, BindingRow, BindingsHost } from '@durun-os/sdk';
import { bindingConflicts, bindingProblem, bindingRows, removeBinding, restoreBinding, rowId, saveBinding } from './bindings.ts';
import { allCommands, bindingOverrides, bindingTable, type Command, findCommand, setBindingOverrides, withAppKeys } from './commands.ts';
import { offerInput, startLearn } from './learn.ts';
import { DEFAULT_BINDINGS, DEFAULT_DEVICE_BINDINGS } from './systemCommands.ts';
import { subscription } from './subscription.ts';

// 読み込みの順によっては systemCommands.ts がまだ評価の途中なので、使うときに読む。
const systemDefaults = (): Binding[] => [...DEFAULT_BINDINGS, ...DEFAULT_DEVICE_BINDINGS];
const listeners = new Set<() => void>();

/** いま効いている割り当て表の全部（既定、アプリのキー、人の上書き）。 */
export const currentBindings = (): Binding[] => bindingTable(systemDefaults());

const adopt = (list: readonly Binding[]): void => {
  setBindingOverrides(list);
  for (const fn of listeners) fn();
};

export const startBindings = (initial: readonly Binding[]): void => {
  setBindingOverrides(initial);
  window.shell.bindings.onChange(adopt);
  window.shell.devices.onInput((input) => void offerInput(input));
};

/** 割り当てが変わったら呼ぶ。戻り値で解除する。 */
export const onBindings = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const write = (next: Binding[]): void => {
  // 続けて編集したときに前の編集を失わないよう、メインの返事を待たずに手元へ入れる。
  adopt(next);
  window.shell.bindings.set(next);
};

/** システムのコマンドの文字列の引数は木の中の id で、人が書ける値ではない。選べる値の無い文字列を求めるものは外す。 */
const bindable = (c: Command, isApp: boolean): boolean => isApp || c.args.every((a) => a.optional || a.type !== 'string' || a.enum);

export const bindingsHost = (register: (dispose: () => void) => void, appTitle: (appId: string) => string | undefined, onHidden: (fn: () => void) => void): BindingsHost => {
  let stopLearn: (() => void) | undefined;
  // 裏に回った葉の取り込みが、ほかの葉へ打ったキーを奪わないように。
  onHidden(() => stopLearn?.());
  const defaults = (): Binding[] => withAppKeys(systemDefaults());
  const rows = (): BindingRow[] => bindingRows(defaults(), bindingOverrides());
  const rowOf = (id: string | undefined): BindingRow | undefined => (id === undefined ? undefined : rows().find((r) => r.id === id));
  const commands = (): BindableCommand[] =>
    allCommands().flatMap((c) => {
      const app = appTitle(c.id.split('.')[0] ?? '');
      return bindable(c, app !== undefined) ? [{ id: c.id, title: c.title, args: c.args, ...(app === undefined ? {} : { app }) }] : [];
    });
  return {
    commands,
    rows,
    conflicts: (binding, except) => bindingConflicts(rows(), binding, except),
    problem: (binding) => bindingProblem(binding, findCommand(binding.command)),
    save: (binding, replace) => {
      write(saveBinding(defaults(), bindingOverrides(), binding, rowOf(replace)));
      return rowOf(rowId('user', binding))?.id ?? rowId('default', binding);
    },
    remove: (id) => {
      const row = rowOf(id);
      if (row && !row.removed) write(removeBinding(bindingOverrides(), row));
    },
    restore: (id) => {
      const row = rowOf(id);
      if (row?.removed) write(restoreBinding(bindingOverrides(), row));
    },
    learn: (fn) => {
      const stop = startLearn(fn);
      stopLearn = stop;
      register(stop);
      return stop;
    },
    onChange: (fn) => subscription(register, onBindings(fn)),
  };
};
