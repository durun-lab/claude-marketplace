// 欄「メモ」。決めたことを先に、メモを後に出す。
import { type Context, GroupBox } from '@durun-os/sdk';
import { NOTE_KINDS, orderNotes } from './model.ts';

export const Notes = ({ context, titles }: { context: Context; titles: Map<string, string> }) => (
  <GroupBox label="メモ">
    {context.notes.length ? (
      <div class="ui-list context-notes">
        {orderNotes(context.notes).map((n) => {
          const { label, icon } = NOTE_KINDS[n.kind];
          const writer = n.by.id ? (titles.get(n.by.id) ?? n.by.id) : '';
          return (
            <div key={n.id} class="context-note">
              <span title={label}>{icon}</span>
              <span class="context-note-text">
                {n.text}
                <span class="context-task-meta">{writer ? `${label}・${writer}` : label}</span>
              </span>
            </div>
          );
        })}
      </div>
    ) : (
      <div class="context-empty">なし</div>
    )}
  </GroupBox>
);
