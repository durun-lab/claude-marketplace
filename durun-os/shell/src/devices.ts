// MIDI と OSC の入力を割り当て表へ通し、コマンドの状態を MIDI の LED と OSC へ返す。ホストの窓の画面だけが持つ（外へ出した窓は持たない）。
import { type Caller, type ContextKeys, createMidi, currentBindings, dispatchDeviceInput, type InputEvent, learnedInput, ledWants, type MidiAccessLike, onBindings, onCommandStates, onSettings, oscStates, setting } from '@durun-os/system';
import { askConfirm } from './Confirm.tsx';
import { contextKeysFor, systemCtx } from './commands.ts';
import { outerWin } from './ctx.ts';

const keys = (): ContextKeys => contextKeysFor(document.activeElement);

/** 割り当ての画面が次の入力を待っている間は真。 */
let waiting = false;

const dispatchInput = (ev: InputEvent, caller: Caller): void => {
  if (waiting) {
    const input = learnedInput(ev);
    if (!input) return;
    waiting = false;
    return window.shell.devices.got(input);
  }
  void dispatchDeviceInput(currentBindings(), ev, keys(), systemCtx, caller, askConfirm).catch((e: unknown) => console.error('機器の入力を処理できません', e));
};

type Midi = ReturnType<typeof createMidi>;
let midi: Midi | undefined;

/** 最後にメインへ渡した OSC の状態。会話の流れなど、状態に関わらない知らせのたびにサーバーへ送らないため。 */
let sentOsc = '[]';

const refreshStates = (): void => {
  midi?.setWants(ledWants(currentBindings(), keys(), systemCtx));
  const osc = setting('devices.oscReply') ? oscStates(currentBindings(), keys(), systemCtx) : [];
  const sig = JSON.stringify(osc);
  if (sig === sentOsc) return;
  sentOsc = sig;
  window.shell.devices.oscStates(osc);
};

let pending = false;
/** 木やイベントが変わったら状態を評価し直す。連続して届く分は 1 回にまとめ、機器へは差分だけが送られる。 */
const refresh = (): void => {
  if (pending) return;
  pending = true;
  // 木の写しはほかの購読が先に差し替えるので、そのあとで読む。
  setTimeout(() => {
    pending = false;
    refreshStates();
  });
};

const startMidi = (): void => {
  let want = false;
  const apply = async (): Promise<void> => {
    const on = setting('devices.midi') === true;
    if (on === want) return;
    want = on;
    if (!on) {
      midi?.close();
      midi = undefined;
      return;
    }
    try {
      const access = (await navigator.requestMIDIAccess({ sysex: true })) as unknown as MidiAccessLike;
      if (!want || midi) return;
      midi = createMidi({ access, onInput: (ev) => dispatchInput(ev, { kind: 'device', id: ev.device }) });
      refresh();
    } catch (e) {
      want = false;
      console.error('MIDI を開けません', e);
    }
  };
  onSettings(() => void apply());
  void apply();
};

/** ホストの窓の画面で、MIDI（設定が有効のとき）と OSC の受信、機器へ返す状態の評価を始める。 */
export const startDevices = (): void => {
  if (outerWin() !== undefined) return;
  startMidi();
  onSettings(refresh);
  onBindings(refresh);
  onCommandStates(refresh);
  window.shell.onLayout(refresh);
  window.shell.bus.onMessage(refresh);
  refresh();
  window.shell.devices.onWaiting((on) => void (waiting = on));
  window.shell.bus.onMessage((m) => {
    if (m.kind === 'osc') dispatchInput({ kind: 'osc', address: m.address, value: m.value }, { kind: 'device', id: 'osc' });
  });
};
