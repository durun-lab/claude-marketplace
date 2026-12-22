# durun-os 用語集

文書とコードで使う言葉の意味。右の列はコードの識別子。新しい用語を足すときはここへ 1〜2 行で書き、同じものを別の言葉で呼ばない。

## 画面の構造

| 用語 | 識別子 | 意味 |
|---|---|---|
| 作業場 | — | durun-os 全体のこと（人間とエージェントが同じ場所で働く）。次のデスクトップとは別で、レイアウトの単位としては使わない |
| デスクトップ | `Workspace` | 仮想デスクトップ。1 つごとに木の根を 1 つ持つ。コードは `workspace`、文書は「デスクトップ」 |
| 木 | `LayoutDoc`、`LayoutNode` | レイアウト全体。葉と枝でできる。変更は必ず `LayoutAction` に通す |
| 葉 | `LeafNode`、leaf | 木の末端。アプリ 1 つと、開き直す `Intent` を持つ |
| 枝 | `ContainerNode`、container | 子を並べる節。並べ方（`ContainerLayout`）は `free`・`split`・`tabs`・`grid` |
| タブ | `tabs`、`TabsProps` | 枝の並べ方の 1 つ。子のうち 1 つだけを出す |
| 整列 | `arrange.ts` | 自由配置の枠が、辺を共有してタイルのように揃っている状態。画面の大きさが変わっても割合を保つ（`fitRects`） |
| 空き | `arrange.ts` | 整列した枠の中にできた空の長方形。1 つだけのときに限り、枠を伸ばして埋められる |
| 外の窓 | `OuterWindow` | ホストの窓の外へ出した、OS の窓。木の一部を根にして持つ |
| ペイン | pane、`PaneView` | ブラウザペイン。ホストが持つ `WebContentsView`。葉の中身として置き、貸し出し（lease）でセッションに操作させる |
| 休ませる | `hidden`、`suspended`、`failed` | 見えない葉の段階。`hidden` は要素を残して止め、`suspended` は保存値を取って要素の中身を捨てる。`failed` は例外で止まった状態で別扱い |
| 起きている葉 | `isLeafAwake` | `active` の葉だけ。イベントの配信先を絞る |

## アプリとシステム

| 用語 | 識別子 | 意味 |
|---|---|---|
| アプリ | `defineApp`、`AppId` | マニフェストと mount でできる、葉に載る部品。依存は `@durun-os/sdk` だけ |
| Intent | `Intent` | 「何をどう開くか」の要求。葉に持たせて、開き直しや通知から開くのに使う。`title` を入れると、窓の見出しとタスクバーのボタンのアプリ名の代わりに出る |
| capability | マニフェストの `capabilities` | アプリが宣言した、ホストの機能の窓口（`storage`・`open`・`changes`・`files`・`reviews` など）。宣言したものだけ受け取る。`files` は、この PC のフォルダとファイルを読むだけ（一覧・入口・中身・既定のアプリで開く）で、ホストのメインが fs で答える |
| インスタンス | `mountLeaf`（`system/src/apps.ts`） | 窓（葉）1 枚が、アプリの 1 インスタンス。mount・Intent・保存値は葉ごとに持つ。アプリの設定（`settings`）と JS のモジュール直下の変数は全部の窓で共有するので、窓ごとの状態は mount の中に置く。コマンドは手前の起きている葉 1 枚だけに届く（`docs/design.md` の「どの葉か」） |
| ホスト | `hosts/electron` | 窓・通知・保存・ブラウザペインなど OS に近い機能を持つ層 |
| システム | `system/` | 登録・起動・木・保存・コマンド・イベントを持つ層。ホストとの約束は `system/src/types.ts` |
| 資源 | resource、`defineResource` | サーバーが持つ、名前で読める値（例: `conversations`）。画面は一覧と差分で追う |
| プレビュー | `explorer.showPreview`、`FileContent` | エクスプローラーで選んだファイルの中身を出す、右の欄。文字と画像だけ |
| お気に入り | `explorer.favorites` | エクスプローラーのメニューから足すフォルダ。30 件まで。全部の窓で共有し、コントロールパネルには出さない（設定の `hidden`） |
| rev | `rev` | 資源ごとの版の番号。再接続したとき、続きの差分だけを受け取るのに使う |
| 命令 | `Command`、`durun-os <範囲> <操作>` | MCP の唯一のツール `durun-os` から呼ぶ操作。範囲はアプリの id か `os` |
| 割り当て | `Binding`、`BindingRow`、capability `bindings` | 「入力 → コマンドと引数」の 1 行。入力はキー・マウス・MIDI・OSC。コントロールパネルの分野の名前も「割り当て」 |
| 取り込み | `learn`（`system/src/learn.ts`） | 次に届いた入力を、編集中の割り当ての入力欄に入れる操作（MIDI learn）。git の取り込み（merge）とは別 |
| コマンドの状態 | `CommandState`、`Mounted.states` | コマンドが機器へ返す点灯と値。MIDI は LED、OSC は「送り返し」で同じアドレスへ返す |

## セッション

| 用語 | 識別子 | 意味 |
|---|---|---|
| 会話 | `Conversation`、`ConversationId` | durun-os が表に持つ Claude Code の 1 つながりの会話。id は durun-os が決め、中身の Claude Code の session id は `segments` が持つ |
| segments | `segments` の表 | 会話に属する Claude Code の session id の列と、会話ログの場所。`/clear` や再開で session id が変わっても、会話の id は変わらない |
| 持つセッション | `ownership: 'owned'`、`driver` | durun-os が Agent SDK の `query()` で起動し、発言・権限の答え・compact などを握るセッション |
| 見るだけのセッション | `ownership: 'observed'` | 人間が端末などで起動したもの。会話ログとセッション記録から一覧と状態だけを読み、操作はしない |
| 引き取り | `adopt`（端末へ戻すのは `release`、区切りの `ended_by = 'release'`） | 見るだけのセッションを、止まり終えたのを確かめてから `resume` し、持つセッションにすること |
| 書き手 | `sdk`・`terminal`・`none` | 会話ログに書くプロセス。会話ごとに 1 つだけにして、2 つが同時に書かないようにする |
| 送信 | `Delivery`、`Sender` | 発言を会話へ届ける操作と、その列。送り手は `human`・`app`・`agent`・`workflow` |
| 確認待ち | `Pending` | 権限や質問への答えを待っている状態。答えるまで残す |
| 要対応 | `AttentionList`、capability `attention`、アプリ `inbox` | 答え待ち、レビューの依頼、届かなかった送信、見ていないエラー・返答のある会話。一覧のアプリの名前も「要対応」 |
| レビューの依頼 | `ReviewRequest`、capability `reviews`、`durun-os review request` | 会話が人間に差分を見てほしいと頼み、答えを待っているもの。会話ごとに 1 つ |
| 指摘、指摘なし | `ReviewComment`、`approveMessage` | レビューの答え。指摘は差分の行に付けて 1 通で送り、指摘なしは指摘を付けずに返す |
| 比較 | `DiffCompare`（`A...B`） | アプリ「差分」で、比較元と比較先を選び、2 つの分岐点から比較先までを見ること。読むたびに解き直す |
| 会話のトークン | `ConversationTokens`、`CONVERSATION_TOKEN_HEADER` | MCP の呼び手が URL の会話の本人かを確かめる乱数。起動のたびに替え、メモリにだけ持つ |
| 身元違い | `mismatched_identity`、`unverifiedIdentity` | アカウントの身元が覚えているものと違い、人間がまだ確かめていない状態。送信を止める。会話の葉の「アカウントの確認」で、このまま続けるか、アカウントを替える |
| 届かなかった送信 | `undelivered`、`FailedDelivery` | `failed` になり、人間がまだ片付けていない送信。要対応の種類の名前は「送信失敗」 |
| アーカイブ | `archive`、`ConversationPlace` | 会話を一覧から外すだけの操作と、その置き場所 |
| ゴミ箱 | `trash`、`ConversationPlace` | 破棄を待つ置き場所。戻すと、入れる前の場所に戻る |
| 破棄 | `discard` | ゴミ箱の会話を durun-os の表から消す、戻せない操作。Claude Code の会話ログは消さない |
| 整形・原文 | `MarkdownView`・`MarkdownSource`、`ChatState.replies`、`DocView` | Markdown を見出しや表の形にして出すのが「整形」、元の文字のまま出すのが「原文」。資料の葉と、会話の葉の Claude の返答で切り替える |
| 要点 | `PermissionText.line`、`permissionText`、`PermissionAsk` | 許可の確認で、何を許すのかを 1 行にした文（コマンドやパス）。要対応と会話の葉で同じものを出し、広げると入力の全部を読める |
| ログインの様子 | `Account.login`、`AccountLogin` | 足したアカウントの、未ログイン・ログインの途中・未確認・確認済み。ログインの端末を開いた事実と、身元を聞けた時刻だけで決める |
| 下書き | `ChatState.drafts` | 送信欄の、まだ送っていない本文と添付。会話ごとに持つ |
| 添付 | `Attachment` | 発言に添える画像かファイル |
| 使用量 | `UsageWindow` | アカウントごとの、5 時間と 7 日の上限に対して使った割合。会話の「残量」とは別 |
| フック | `HookEvent`、`HookHealth` | Claude Code のイベントの通知。状態の根拠にはせず、来るはずの数と照らして欠けを `HookHealth` に出す |
| 環境に置くもの | `docs/session-sdk.md` の同名の節 | durun-os が利用者の環境に置いてよい場所の決まり。データディレクトリ、プラグイン 1 つ（`session-link`）、起動の引数の 3 か所に収める |

## コンテキスト

設計は `docs/context.md`。実装した単位は、その「実装の順番」の表にある。

| 用語 | 識別子 | 意味 |
|---|---|---|
| コンテキスト | `Context`、`ContextId` | 1 つの仕事に属する会話・資料・外の参照・タスク・メモの束。サーバーが持ち、葉は Intent の `context` で指す。Claude の「コンテキストウィンドウ」とは別で、そちらは省かずに書く |
| 資料 | `ContextRef`（`kind: 'doc'`）、`DocIntent` | コンテキストに属する、Intent で開けるもの。葉を閉じても残る。本文はデータディレクトリのファイルに置き、アプリ「資料」（`doc`）が出す |
| 整理 | `ContextDocChange` | 資料の欄で、名前の変更・並べ替え・隠すを行うこと。隠した資料は消えず、戻せる |
| 外の参照 | `ContextRef`（`kind: 'link'`）、`LinkIntent` | コンテキストに属する PR・JIRA・URL。担当の会話（`owner`）を 1 つ持てる。画面の欄の名前は「リンク」 |
| 引き継ぎ | `handover`、`Handover` | 会話を止め、同じコンテキストに新しい会話を立てて、同じ仕事を続けさせること。担当も移る。端末などの会話を持つセッションにする「引き取り」（`adopt`）とは別 |
| 上限 | `ContextLimits`、`conversations.addDepth`・`conversations.maxRunning` | 会話が `context start` で会話を足すときの、深さと、同時に動く数の限り。画面の項目名は「追加の深さ」「同時に動く数」で、分野は「会話」。使用量の上限とは別 |
| 残量 | `contextWindow`（`size` から `used` を引いた値） | 会話のコンテキストウィンドウの、自動 compact が走る位置（`size`）までの残り。画面の項目名も「残量」にし、「コンテキスト」とは呼ばない |

## 文書でそろえた言葉

- 「作業場」は durun-os 全体を指すときだけ使う。レイアウトの単位は「デスクトップ」にそろえた（`design.md` の `LayoutDoc` のコメントを直した）。
- 「足跡」は「環境に置くもの」にそろえた。
- 次の言い回しの揺れは、意味が文脈で分かるので直していない。見つけたら上の言葉にそろえる。
  - 会話と「セッション」: 利用者の目に見える単位は「会話」、Claude Code のプロセスや session id を指すときは「セッション」。
  - 窓: 枠（`frame`、自由配置の中の子）、外の窓（OS の窓）、ホストの窓（Electron のウィンドウ）を使い分ける。
