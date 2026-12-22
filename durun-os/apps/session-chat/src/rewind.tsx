// rewind の行き先と戻し方。発言の見出しの「戻す」で行き先を選び、その発言のすぐ下で戻し方を決める。
import { Button, type Conversation, type Item, LinkButton, Radio } from '@durun-os/sdk';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Sessions } from './hooks.ts';
import { reasonOf, type RewindAs, textOfItem, whyNotRewind } from './model.ts';

/** 戻した後に続きを話す会話と、送信欄に戻す発言の本文。 */
export type Rewound = (next: Conversation, as: RewindAs, text: string) => void;

const FILES_HELP = 'その発言を送った時点のファイルに戻す。Bash だけで変えたファイルは戻らない';

type PanelProps = { c: Conversation; item: Item; sessions: Sessions; done: Rewound; close: () => void };

const RewindPanel = ({ c, item, sessions, done, close }: PanelProps) => {
  const [files, setFiles] = useState(false);
  const [as, setAs] = useState<RewindAs>('inPlace');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const el = useRef<HTMLDivElement>(null);
  // 末尾の発言の下で開くと欄が見える範囲の外に出るので、見える所まで送る。
  useLayoutEffect(() => el.current?.scrollIntoView({ block: 'nearest' }), []);
  // 欄を開いている間にターンが始まることがあるので、開いた後も可否を見る。
  const no = whyNotRewind(c);
  const run = (): void => {
    setBusy(true);
    setError('');
    sessions.rewind(c.id, { to: item.id, files, as }).then(
      (next) => {
        close();
        done(next, as, textOfItem(item));
      },
      (e: Error) => {
        setBusy(false);
        setError(reasonOf(e));
      },
    );
  };
  const name = `rewind-${c.id}`;
  return (
    <div class="session-chat-rewind" ref={el}>
      <div class="session-chat-rewindrow" title={FILES_HELP}>
        <span class="session-chat-rewindname">戻すもの</span>
        <Radio name={`${name}-files`} label="会話" checked={!files} disabled={busy} onSelect={() => setFiles(false)} />
        <Radio name={`${name}-files`} label="会話とファイル" checked={files} disabled={busy} onSelect={() => setFiles(true)} />
      </div>
      <div class="session-chat-rewindrow" title="新しい会話を選ぶと、この会話は今のまま残る">
        <span class="session-chat-rewindname">続ける会話</span>
        <Radio name={`${name}-as`} label="この会話" checked={as === 'inPlace'} disabled={busy} onSelect={() => setAs('inPlace')} />
        <Radio name={`${name}-as`} label="新しい会話" checked={as === 'fork'} disabled={busy} onSelect={() => setAs('fork')} />
      </div>
      <div class="session-chat-rewindrow">
        <span class="session-chat-error">{error || no}</span>
        <Button compact onClick={close} disabled={busy}>
          やめる
        </Button>
        <Button primary compact onClick={run} disabled={busy || no !== undefined} title={no ?? 'この発言の直前まで戻し、発言の本文を送信欄に入れる'}>
          {busy ? '戻しています' : '戻す'}
        </Button>
      </div>
    </div>
  );
};

type RewindProps = { c: Conversation; sessions: Sessions; items: Item[]; hasMore: boolean; done: Rewound };

/** 履歴の 1 項目に添える「戻す」と、選ばれた項目の下に出す欄。道具の列は狭い葉で見切れるので、履歴の側に置く。 */
export const useRewind = ({ c, sessions, items, hasMore, done }: RewindProps): ((item: Item) => { action?: ComponentChildren; children?: ComponentChildren }) => {
  const [target, setTarget] = useState('');
  return (item) => {
    if (item.kind !== 'user' || item.draft || item.subagent) return {};
    const no = whyNotRewind(c, { items, hasMore, item });
    return {
      action: (
        <span class="session-chat-back" title={no ?? 'この発言の直前まで戻す'}>
          <LinkButton disabled={no !== undefined} onClick={() => setTarget(target === item.id ? '' : item.id)}>
            戻す
          </LinkButton>
        </span>
      ),
      children: target === item.id && <RewindPanel key={item.id} c={c} item={item} sessions={sessions} done={done} close={() => setTarget('')} />,
    };
  };
};
