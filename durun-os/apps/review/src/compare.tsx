// 比較する 2 つを選ぶ欄。GitHub の比較の画面に倣い、ブランチを選ぶかコミットを書いて、2 つの分岐点から後ろ側までを出す。
import { type BranchList, Button, Select, TextInput } from '@durun-os/sdk';
import { useState } from 'preact/hooks';
import { comparable, type Compare, defaultCompare } from './model.ts';

type SideProps = { label: string; value: string; branches: BranchList | undefined; onInput: (v: string) => void; onEnter: () => void };

const Side = ({ label, value, branches, onInput, onEnter }: SideProps) => {
  const names = [...(branches?.local ?? []), ...(branches?.remote ?? [])];
  return (
    <div class="review-compare-side">
      <span class="review-compare-name">{label}</span>
      <Select value={names.includes(value) ? value : ''} options={[{ value: '', label: '（ブランチ）' }, ...names.map((n) => ({ value: n, label: n }))]} onChange={(v) => v && onInput(v)} />
      <TextInput value={value} onInput={onInput} onEnter={onEnter} placeholder="ブランチかコミット" />
    </div>
  );
};

type Props = { value: Compare | undefined; branches: BranchList | undefined; error: string; onShow: (c: Compare) => void };

export const CompareBar = ({ value, branches, error, onShow }: Props) => {
  // 触っていない欄は、ブランチの一覧が届いてから決まる初めの値を使う。
  const [typed, setTyped] = useState<Partial<Compare>>({});
  const now = { ...(value ?? defaultCompare(branches)), ...typed };
  const picked = { from: now.from.trim(), to: now.to.trim() };
  const ready = comparable(picked.from) && comparable(picked.to);
  const show = (): void => void (ready && onShow(picked));
  return (
    <div class="review-compare">
      <Side label="比較元" value={now.from} branches={branches} onInput={(from) => setTyped({ ...typed, from })} onEnter={show} />
      <Side label="比較先" value={now.to} branches={branches} onInput={(to) => setTyped({ ...typed, to })} onEnter={show} />
      <Button compact disabled={!ready} title="2 つの分岐点から比較先までの差分を出す" onClick={show}>
        表示
      </Button>
      {(error || branches?.error) && <span class="review-error">{error || branches?.error}</span>}
    </div>
  );
};
