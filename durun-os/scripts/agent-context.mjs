// 会話の代わりに、durun-os が起動した会話と同じ道（MCP の URL に会話の id）で durun-os context の命令を呼ぶ。claude は起動しない。
// 使い方: pnpm sandbox の間に `pnpm agent:context [会話の id]`。id を省くと、起動しない会話を 1 つ始めて使う。
// 別のポートとデータで試すときは DURUN_OS_PORT と DURUN_OS_DATA_DIR を渡す。
import { os } from './agentConversation.mjs';

await os('context help');
await os('context show');
await os('context list');
// id を渡した会話に発言があれば、直近の分が出る。
await os('context history', { limit: 10 });
await os('context open', { title: '確かめの資料', body: '# 確かめの資料\n\n会話が durun-os context open で渡した本文です。\n- 葉が会話の隣に開く\n- アプリ「コンテキスト」の「資料」に載る\n- サーバーを起こし直しても残る' });
const { docs } = JSON.parse(await os('context show'));
const doc = docs.at(-1).id;
await os('context read-doc', { doc, limit: 10 });
await os('context read-doc', { doc, offset: 10 });
await os('context read-doc', { doc: '無い資料' }, { refused: true });
const [first] = JSON.parse(await os('context set-tasks', { tasks: [{ title: '確かめのタスク' }] }));
await os('context set-tasks', { tasks: [{ title: '子のタスク', parent: first.id, state: 'completed' }] });
await os('context claim-task', { task: first.id });
await os('context note', { text: '確かめのメモ' });
await os('context note', { text: '確かめの決めたこと', kind: 'decision' });
await os('context show');
