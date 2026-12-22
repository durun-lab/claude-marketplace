// 会話の代わりに、durun-os が起動した会話と同じ道で durun-os os の命令（窓を開く・閉じる・デスクトップを移る）を呼ぶ。claude は起動しない。
// 使い方: pnpm sandbox の間に `pnpm agent:os [会話の id]`。画面で開いている会話の id を渡すと、窓はその隣に開く。
// デスクトップを移る呼び出しは、画面に出る確認で「実行」を押すと通る。
import { os } from './agentConversation.mjs';

const report = async () => JSON.parse(await os('os windows'));
const idIn = (text) => /葉 (\S+) を開きました/.exec(text)?.[1];

await os('os help');
const { desktops } = await report();
const opened = idIn(await os('os open', { app: 'explorer', target: process.cwd() }));
await os('os open', { app: 'terminal' }, { refused: true });
const others = desktops.flatMap((d) => d.leaves).filter((l) => !l.context);
if (others[0]) await os('os close', { window: others[0].id }, { refused: true });
await report();
if (opened) await os('os close', { window: opened });
const next = desktops.find((d) => !d.active);
if (next) await os('os switch-desktop', { desktop: next.id });
await report();
