// 送信欄の下のモデルの切り替え。選ぶとすぐ替わり、次の応答から効く（Claude Code の /model と同じ）。
import { type Conversation, Select, TextInput } from '@durun-os/sdk';
import { useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { conversationModel, MODEL_OTHER, whyNot } from './model.ts';

export const ModelPicker = ({ c, sessions, fail }: { c: Conversation; sessions: Sessions; fail: (message: string) => void }) => {
  const [typing, setTyping] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { value, options, detail } = conversationModel(c);
  const no = whyNot(c, 'setModel');
  const pick = (model: string): void => {
    setTyping(undefined);
    if (model === value) return;
    setBusy(true);
    fail('');
    sessions
      .setModel(c.id, model)
      .catch((e: Error) => fail(e.message))
      .finally(() => setBusy(false));
  };
  const disabled = busy || no !== undefined;
  if (typing !== undefined) {
    return (
      <div class="session-chat-model" title="Enter で替え、Esc でやめる" onKeyDownCapture={(e) => e.isComposing && e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && !e.isComposing && setTyping(undefined)}>
        <span class="session-chat-fieldname">モデル</span>
        <TextInput value={typing} onInput={setTyping} onEnter={(v) => (v.trim() ? pick(v.trim()) : setTyping(undefined))} placeholder="モデル名" width={130} />
      </div>
    );
  }
  return (
    <label class="session-chat-model" title={no ?? detail}>
      <span class="session-chat-fieldname">モデル</span>
      <Select value={value} options={options} disabled={disabled} onChange={(v) => (v === MODEL_OTHER ? setTyping('') : pick(v))} />
    </label>
  );
};
