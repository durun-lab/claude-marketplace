# アプリ

アプリ 1 本は `apps/<id>/` に閉じる。読むのはそのアプリと `sdk/src/index.ts` で足りる。

- import は `@durun-os/sdk` と preact だけにする。
- 宣言（`defineApp`）の `capabilities` に書いたものだけが `ctx.host` に入る。足りなければ宣言に足す。
- ほかのアプリと交わすイベントは、`events: { emits, subscribes }` に宣言した名前だけ `ctx.events` で出し入れできる。中身は運ばないので、受けた側が `ctx.host.resources`（capability `resources`）で読み直す。
- 保存値の形を変えたら `stateVersion` を上げ、`migrate` で古い版を読み替える。
- 人が変えたくなる値は、マニフェストの `settings` にスキーマで書く（キーは「アプリの id.」で始める）。コントロールパネルに自動で出る。読み書きと購読は capability `settings` の `ctx.host.settings`。
- 見た目は `src/style.css` に書き、クラス名はアプリの id で始める。ボタン・入力・一覧・タブなどは sdk の部品を使い、色はトークン（`var(--face)` `var(--window)` `var(--hilite)` など）で書く。スキン（XP と 98）を替えても馴染むようにするため。部品の一覧は `apps/ui-gallery/`。
- エージェントから呼べる操作は、セッションから `durun-os <アプリの id> <操作>` で呼ぶ。操作の名前は動詞で、小文字とハイフンだけにする（設計書の「命令の決まり」）。MCP のツールをアプリで足さない。
- 新しいアプリを載せるには、`hosts/electron/src/renderer/entry.ts` の一覧と `hosts/electron/package.json` の依存に足す。
- 例: `apps/notes/`（storage と stateVersion、アプリの設定の項目）、`apps/control-panel/`（settings）、`apps/browser/`（browserPane）、`apps/session-chat/`（互換のアプリ）。
