# アプリ

アプリ 1 本は `apps/<id>/` に閉じる。読むのはそのアプリと `sdk/src/index.ts` で足りる。

- import は `@durun-os/sdk` と preact だけにする。
- 宣言（`defineApp`）の `capabilities` に書いたものだけが `ctx.host` に入る。足りなければ宣言に足す。
- 保存値の形を変えたら `stateVersion` を上げ、`migrate` で古い版を読み替える。
- 見た目は `src/style.css` に書き、クラス名はアプリの id で始める。ボタンなどの部品は sdk の `Button` を使う。
- 新しいアプリを載せるには、`hosts/electron/src/renderer/entry.ts` の一覧と `hosts/electron/package.json` の依存に足す。
- 例: `apps/notes/`（storage と stateVersion）、`apps/browser/`（browserPane）、`apps/session-chat/`（互換のアプリ）。
