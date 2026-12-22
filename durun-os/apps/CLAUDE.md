# アプリ

アプリ 1 本は `apps/<id>/` に閉じる。読むのはそのアプリと `sdk/src/index.ts` で足りる。

- import は `@durun-os/sdk` と preact だけにする。
- 宣言（`defineApp`）の `capabilities` に書いたものだけが `ctx.host` に入る。足りなければ宣言に足す。
- ほかのアプリと交わすイベントは、`events: { emits, subscribes }` に宣言した名前だけ `ctx.events` で出し入れできる。中身は運ばないので、受けた側が `ctx.host.resources`（capability `resources`）で読み直す。
- 窓ごとの状態（履歴・選択・開いているもの）は mount の中に置く。モジュール直下の変数は全部の窓で共有される。
- 窓の見出しとタスクバーのボタンは、`ctx.setIntent` に `title` を入れると、アプリ名の代わりにその文字が出る（エクスプローラーのフォルダ名など）。自分の葉を閉じるのは `ctx.close()`。
- 保存値の形を変えたら `stateVersion` を上げ、`migrate` で古い版を読み替える。
- 人が変えたくなる値は、マニフェストの `settings` にスキーマで書く（キーは「アプリの id.」で始める）。コントロールパネルに自動で出る。読み書きと購読は capability `settings` の `ctx.host.settings`。
- 見た目は `src/style.css` に書き、クラス名はアプリの id で始める。ボタン・入力・一覧・タブなどは sdk の部品を使い、色はトークン（`var(--face)` `var(--window)` `var(--hilite)` など）で書く。スキン（XP と 98）を替えても馴染むようにするため。部品の一覧は `apps/ui-gallery/`。
- 外から呼べる操作は、マニフェストの `commands` に宣言し、`mount` が返す `commands` に実行する関数を書く。宣言するだけで、キー（`key`）とセッションの `durun-os <アプリの id> <操作>` の両方から呼べる。操作の名前は動詞で、小文字とハイフンだけにする（設計書の「命令の決まり」）。MCP のツールをアプリで足さない。
  - 関数が文字列を返すと、エージェントにはそれが結果として渡る。`false` は「効かなかった」。
  - 消すなど取り返しのつかない操作は `confirm: true` にする。人間の確認の画面ができるまで、エージェントからは呼べない。
- 新しいアプリを載せるには、`hosts/electron/src/renderer/entry.ts` の一覧と `hosts/electron/package.json` の依存に足す。
- 例: `apps/notes/`（storage と stateVersion、アプリの設定の項目）、`apps/control-panel/`（settings、割り当ての capability `bindings`、アカウントの分野は `sessions` と `sessions.control`）、`apps/browser/`（browserPane）、`apps/session-chat/`（会話。capability `sessions` と `sessions.control`）、`apps/review/`（差分。capability `changes` で git の差分を読み、`sessions.control` の send で指摘を送る。会話に頼まれたレビューは capability `reviews` で読み、答える）、`apps/explorer/`（この PC のフォルダの閲覧。capability `files` で一覧とファイルの中身を読み、窓ごとの履歴を mount の中に持つ。お気に入りは `hidden` の設定の項目）、`apps/inbox/`（要対応。capability `attention` で、答え待ちと見ていない知らせのある会話の一覧を読み、会話の葉を前に出す。許可の確認は `sessions.control` の answer で行の下から答える）、`apps/context/` と `apps/doc/`（コンテキストの欄と資料。capability `contexts`）、`apps/ui-gallery/`（部品の見本）、`apps/terminal/`（durun-os の端末。capability `pty` は id が terminal のアプリにだけ渡り、xterm.js を使えるのもこのアプリだけ）。
