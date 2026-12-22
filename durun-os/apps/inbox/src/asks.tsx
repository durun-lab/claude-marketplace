// 行の下に出す許可の確認。何を許すのかを読める形で出してから、許すか断るかを選ばせる。後に残る許し方は会話の葉にだけ置く。
import { Button } from '@durun-os/sdk';
import type { Ask } from './permission.ts';

type Props = { ask: Ask; busy: boolean; onAnswer: (allow: boolean) => void };

export const AskLine = ({ ask, busy, onAnswer }: Props) => (
  <div class="inbox-ask">
    <details class="inbox-what">
      <summary title={ask.detail}>
        <b>{ask.tool}</b> <code>{ask.line}</code>
      </summary>
      <pre>{ask.detail}</pre>
    </details>
    <Button compact disabled={busy || ask.no !== undefined} title={ask.no} onClick={() => onAnswer(true)}>
      許す
    </Button>
    <Button compact disabled={busy || ask.no !== undefined} title={ask.no} onClick={() => onAnswer(false)}>
      断る
    </Button>
  </div>
);
