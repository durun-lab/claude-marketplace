# durun-os の引き継ぎ（2026-12-23）

## いまの目標

durun-os の中でセッションに指示して、durun-os を開発する一通りの仕事を回せるようにする（人間が決めた、案A）。流れと詰まる所は次の表。

| 段 | 今の状態 | 足すもの |
|---|---|---|
| 1. 会話を始める | 作業フォルダ・モデル・権限・アカウントを選べる（`NewConversation`。モデルと権限の初期値は設定の `session-chat.model`・`session-chat.permissionMode`） | 足りている |
| 2. 指示して見守る | 送信（コマンドの補完、モデルの切り替え、下書き、添付）・書き途中の表示・中断ができ、作業中か答え待ちかは窓の外の印とアプリ「要対応」で分かる | 本物の claude と本物の日本語入力での確かめ |
| 3. 答える | 権限の確認と AskUserQuestion（選択肢・複数選択・その他・タブ）に答えられる（`apps/session-chat/src/ask.tsx`） | 本物で質問に答えて会話が続くことの確かめ |
| 4. 知らせを受ける | OS の通知、タスクバーの点滅と印、通知から会話へ飛ぶ（設計書の「会話の知らせと印」） | 人間が Windows で通知を押して確かめる（README の手順） |
| 5. 結果を見る | 資料はコンテキストに開ける（`durun-os context open`）。差分を見て（ブランチかコミットを 2 つ選ぶ「比較」もある）、行への指摘を会話へ返せる（`apps/review`）。会話からレビューを頼める（`durun-os review request`） | 本物の会話へ指摘を送る確かめと、会話がレビューを頼む確かめ |
| 6. 動かして確かめる | 決まりは設計書の「durun-os の中で durun-os を開発する」、一通り試す手順は README | 人間に session-check と README の手順を走らせてもらう |
| 7. PR にする | セッションが `gh` を Bash で打てる | 足りている。PR の画面は後回し |

段 1〜5 の部品は main に入っている（#407〜#410）。残りは人間の確かめ（Issue #424）。

## いまの状態

- main に入っているもの: 作業場（シェル、デスクトップ、木の組み替え、外の窓とホストへ戻す、ペインの貸し出し）、XP と 98 のスキン、設定とコントロールパネル（項目名は名詞、help の欄）、イベントと差分の配信、コマンドとキー・マウス（進む・戻る、主ボタン、見出しのダブルクリック）、MIDI と OSC、認証の仲介、開発中のアプリの差し替え、壁紙、スタートメニュー、セッションの sdk（D・F・H・J・K まで）、会話を始める欄、質問への答え、会話の知らせと印、要対応（`apps/inbox`）とタスクバーの件数、会話のアーカイブ・ゴミ箱・破棄と題名の変更、送信欄（コマンドの補完、モデルの切り替え、下書き、添付）、割り当ての画面と取り込み・状態の点灯・OSC の送り返し・外の窓への入力、通知領域の使用量、差分のレビュー、エクスプローラー（`apps/explorer`、capability `files`）、コンテキスト（`docs/context.md` の「実装の順番」の 1 と、単位ア〜ケの全部。引き継ぎ #430、タスクバー #427、アプリ「コンテキスト」の欄の崩れの直し #429、資料の本文を読む命令 `context read-doc` #435 を含む）、範囲 `os` の書く操作 `open`・`close`・`switch-desktop`（#432）、会話の葉の、待たせている送信を直す・取り消す欄と rewind の行き先を選ぶ欄（#433）、起動の指定の保存（#447）、会話が会話を足す上限（#448）、要対応で許可に答える（#449）、`context open` を奥に開く（#450）、エクスプローラーのプレビューとお気に入り（#451）、レビューの依頼（#452）、狭い画面の直し（#454）、区切りのレビューの直し（#455・#456）、MCP の会話ごとのトークン（#457）、分岐した会話のアカウントの引き継ぎ（#460）、身元を確かめる欄（#461）、資料の Markdown の描画（#462）、コンテキストの名前と目的の変更（#463）、届かなかった送信の知らせと欄（#464）、差分の比較（#465）、資料の名前の変更・隠す・並べ替え（#466）。
- `pnpm check` は通り、テストは 749 件すべて通る（2026-12-23）。
- 区切りのコードレビューは 2 回。1 回目（#417〜#444）の指摘は全部 main に入った。2 回目（#445〜#466）の指摘の直しと、画面の確かめは進行中で、結果は Issue #453 に足す。
- 本物の claude と実機（MIDI・OSC の機器、本物のマウス）で確かめていないものが多い。コンテキスト以降に足した分は、偽の driver・偽の機器・合成の操作でだけ確かめている（Issue #424）。
- 本物の claude での `pnpm session-check` は、2026-12-08 に 16 項目中 15 項目が通った。落ちた「引き取り」は、人間が OS の端末の窓を開く案内を見られなかったためで、その前の回は同じコードで通っている。出力がバックグラウンドに回ると案内が人間に見えないので、頼むときは途中のログ（`tee` の先）を読んで伝える。その後に足した項目（引き継ぎ、送信欄など）は走らせていない（Issue #424）。session-check は終わると、その回が作った作業場・会話ログ・セッション記録を消す（残すときは `--keep`、`scripts/sessionCheckCleanup.ts`）。
- 会話を durun-os のサーバーにつなぐのは、持つセッションだけ（起動の `mcpServers` に `/mcp/<会話の id>`）。外の端末のセッションはつながない（人間が決めた）。
- 確かめ方は、`DURUN_OS_EVAL` の合成の操作と `DURUN_OS_SHOT` の画面。本物のマウスと本物の claude で確かめるのは人間。

## 再開のしかた

```
cd durun-os
pnpm install
pnpm check && pnpm test
pnpm sandbox
```

作業は main から新しいブランチを切って始める（`feature/...` か `fix/...`）。

- Claude デスクトップで作業している間は、durun-dashboard のプラグインを無効にしている（`~/.claude/settings.json` の `enabledPlugins`）。PR は `gh pr create` で作り、人間への頼みごとは会話で直接する。
- 人間が `pnpm sandbox`（ポート 7341）を開いていることが多い。自分で試すときは、ポートとデータを分けて起動する（`DURUN_OS_PORT=7351` など、`DURUN_OS_DATA_DIR`・`DURUN_OS_USER_DATA`・`CLAUDE_CONFIG_DIR` をジョブの一時ディレクトリへ）。人間に試してもらう窓も、人間の sandbox とは別のポートとデータで開く。
- 合成のポインタ操作は、`pointerdown` を掴む要素へ、`pointermove` と `pointerup` を `document.documentElement` へ送る（ドラッグ中に掴んだ要素が描き直されて消えるため）。撮るまでの待ちは `DURUN_OS_SHOT_DELAY`、窓の大きさを変えるのは `DURUN_OS_RESIZE`（README の環境変数の表）。
- 人間の sandbox が動いている間は、同じ worktree で `pnpm install` しない。動いている Electron のファイルを消してしまい、入れ直しが失敗する。
- main はマージキュー。PR は積み上げず、どれも main に向ける。続けて入れると衝突しやすい（`sdk/src/index.ts`、`system/src/apps.ts`、`main.ts`、`Shell.tsx`、`conversationsControl.ts`）ので、キューから外れたら最新の main を取り込んで衝突を解き、入れ直す。`gh pr merge <番号> --merge` が自動マージを有効にするだけで入らないときは、`--disable-auto` の後に `gh pr merge <番号>` を打ち直す。

## 置き場所

| もの | 場所 |
|---|---|
| 読む範囲の案内 | `durun-os/CLAUDE.md`、アプリは `apps/CLAUDE.md`（起動と試し方は `durun-os/README.md`） |
| 設計書 | `durun-os/docs/design.md` |
| コンテキスト | 設計は `durun-os/docs/context.md`（人間が決めたことは末尾、実装で決めたことは「実装の順番」の下）。型は `sdk/src/contexts.ts`。サーバーの権威は `server/src/contexts.ts`（表は `contextStore.ts`、タスクは `contextTasks.ts`、メモは `contextNotes.ts`、外の参照は `contextLinks.ts`、要約は `contextSummary.ts`、引き継ぎは `contextHandover.ts`、命令は `contextCommands.ts` と `contextConversations.ts`、HTTP は `contextsHttp.ts`、会話を足す上限は `contextLimits.ts`）。残量は `claude-link/src/contextWindow.ts`。閉じる・開き直すは `system/src/shelf.ts` と `hosts/electron/src/main/contexts.ts`。タスクバーで寄せる順は `system/src/taskbar.ts`。画面は `apps/context/`（引き継ぎは `handover.tsx`）と `apps/doc/`、引き継いだ会話の葉は `apps/session-chat/src/handover.tsx`、葉の置き場所は `system/src/layout.ts` の `intentPlace` |
| 用語集 | `durun-os/docs/glossary.md`（木・葉・デスクトップ・持つセッションなどの言葉と識別子） |
| 会話 | 設計は `docs/session-sdk.md`。型は `sdk/src/sessions.ts`。置き場所（アーカイブ・ゴミ箱・破棄）は `server/src/conversationPlaces.ts`、画面は `apps/session-chat/src/places.tsx`。送信欄は `composer.tsx`・`completion.tsx`・`modelPicker.tsx`・`attach.tsx`。使用量は `server/src/accountUsage.ts`、`system/src/usage.ts`、`shell/src/UsageTray.tsx` |
| 要対応 | 数え方は `system/src/attention.ts`、アプリは `apps/inbox/`（行で答える確認は `permission.ts`、「許す」の守りは `guard.ts`）、件数と印は `shell/src/attention.tsx`、型は `sdk/src/attention.ts` |
| レビューの依頼 | サーバーは `server/src/reviews.ts`・`reviewCommands.ts`・`reviewsHttp.ts`・`changeRange.ts`、画面は `apps/review/src/request.tsx`、型は `sdk/src/reviews.ts` |
| 差分の比較 | `server/src/changeRange.ts`・`changes.ts`、画面は `apps/review/src/compare.tsx` |
| 届かなかった送信 | `server/src/deliveryQueue.ts`・`undelivered.ts`、画面は `apps/session-chat/src/failed.tsx` |
| 身元の確認 | 画面は `apps/session-chat/src/identity.tsx`、照合は `server/src/accounts.ts` |
| 資料の描画と整理 | 描画は `apps/doc/src/`（`inline.ts`・`markdown.ts`・`view.tsx`）、整理は `server/src/contextDocs.ts` と `apps/context/src/docs.tsx` |
| エクスプローラー | 画面は `apps/explorer/`、fs を読むのは `hosts/electron/src/main/files.ts`、型は `sdk/src/files.ts` |
| MCP の呼び手 | `server/src/token.ts`・`main.ts` の `callerOf`、起動で渡すのは `server/src/mcp.ts` の `mcpLaunch` |
| 機器と割り当て | `system/src/commands.ts`・`bindings.ts`・`learn.ts`・`midi.ts`・`midiProfiles.ts`、`shell/src/devices.ts`、`server/src/osc.ts`・`oscOut.ts`、ホストの `bindings.ts`・`deviceLink.ts`、型は `sdk/src/bindings.ts`、画面は `apps/control-panel/src/bindings.tsx`・`bindingForm.tsx` |
| 木の操作（素の TS） | `system/src/layout.ts`（アクション、外の窓）、`tree.ts`、`containers.ts`、`arrange.ts`（整列、追従、空き） |
| 葉の生かし方 | `system/src/apps.ts`（置き場、hidden と suspended、エラー境界、起きている葉の判定） |
| 設定 | `system/src/settings.ts`（システムの項目のスキーマ）、アプリはマニフェストの `settings`、保存はメイン、画面は `apps/control-panel/` |
| コマンドとキー | system のコマンドの登録と割り当て表（`when` 付き）、アプリのコマンドは `Mounted.commands` |
| 認証の仲介 | 保存と許可はメインの `secrets.ts`・`auth.ts`、中継はサーバーの `authBroker.ts`、アプリの口は sdk の `host.auth`（`auth` と `auth.manage`）、画面は `apps/control-panel/src/auth.tsx`。設計は design.md の「認証情報」 |
| MCP の命令 | `server/src/commands.ts`（表と help）、`appCommands.ts`（アプリと os の命令）、`hostLink.ts`（ホストとの 1 本の道）、ホストの `commandLink.ts`、画面の `shell/src/commands.ts` の `startAgentCommands` |
| イベントと差分 | `server/src/` の bus（SSE）、ホストの `busLink.ts`、sdk の `ctx.events` と `ctx.host.resources` |
| スキンと部品 | `ui/src/`（`base.css`、`skins/xp.css`・`skins/98.css`、部品の `*.tsx`）、見本は `apps/ui-gallery/` |
| シェル | `shell/src/drag.ts`、`regions.ts`、`Frame.tsx`・`Node.tsx`・`Leaf.tsx`・`Taskbar.tsx`・`menus.ts`・`contextNames.ts` |
| undo・redo | `hosts/electron/src/main/main.ts` の `apply` |
| 外へ出した窓 | `hosts/electron/src/main/outer.ts`、`shell/src/drag.ts` の `tearOff`・`dragOuter`・`onOuterDrag`（ホストへ戻す） |
| ブラウザペイン | `hosts/electron/src/main/panes.ts`（CDP の許可リスト、最小化中に預ける窓、休ませるときに閉じる） |

## 人間が決めたこと

| 決めたこと | 補足 |
|---|---|
| 仮想デスクトップは「デスクトップ」と呼ぶ | 近年の Windows の複数のデスクトップに合わせる |
| デスクトップの根は自由配置に限る。タイル型は持たない | タイル型は、窓を 1 つ最大化して中を分けたものと同じ |
| 新しいデスクトップは空の自由配置。案内文は出さない | 「+」で足す |
| ドラッグ中は、離したときと同じ配置を描く | 持ち運ぶ窓や点線の枠は使わない |
| 行き先は、掴んでいる窓が無いとしたときの配置で決める | 描いている組み替え後の配置に引きずられないため |
| 窓の上はピラミッドを上から見た形の 9 領域 | 外側の帯（辺から 15%）は別の窓、内側の帯（15〜30%）は同じ窓のペイン、中央はタブ |
| ドラッグ中、マウスが乗っている窓を行き先の種類で塗り分ける | 別の窓は青、ペインは緑、タブはオレンジ |
| 何もない背景の端（32px と画面の外へ行き過ぎた所）で半分に寄る | 上の端は上半分。これで良いかは未確認 |
| 整列した窓は、境界を一緒に動かし、ホストの窓の大きさに追従する | 追従するのは辺の 3 本以上が端かほかの窓の辺に付いている窓 |
| 「左右に並べて表示」「上下に並べて表示」は「整列」にまとめる | 整列の中の空きは仮想の「空き」のタイル |
| ホストの窓の外へ大きくはみ出した窓は、OS の窓として独立させる | 見出しは XP 風を描く。外の窓は 1 組のタイルで、ほかの外の窓をペイン（辺から 30%）かタブとして入れる |
| スキンは本物の XP と 98 にできるかぎり似せる | 将来使う部品も含めて `ui/` に共通部品として持つ。画像は切り抜かず CSS と SVG で描く |
| 設定はコントロールパネルに集め、項目を足すだけで画面に出る受け皿にする | 項目名は名詞（`スキン ◉ Windows XP ○ Windows 98`、`自動休止 5 分`）。単位は値の側（`unit`）。説明は項目名に書かず `help` に書き、左の欄に、操作中の項目のものだけを出す |
| 見出しのダブルクリックで最大化と元のサイズを切り替える（外の窓も、98 も XP も） | ポインタを文書の根に捕まえるので dblclick は届かない。`drag.ts` が 500ms・4px で数える（Windows の既定） |
| 窓の右ドラッグは整列せずそのまま動かし、短い右クリックはメニュー。割り当てはコントロールパネルの「マウス」の「主ボタン ◉ 左 ○ 右」で入れ替える（Windows 11 の設定に倣う） | 主（既定は左）が整列、副（右）がそのまま動かす。動いたと見なす距離は 4px（Windows の SM_CXDRAG）。外の窓の右ドラッグは合成の操作で未確認 |
| 「配置を固定する」は持たない | |
| 差分のレビューの表示は ui の部品で描く自前の表のまま。CodeMirror 6 は、その葉を作るときに一緒に入れる | 入れるには `apps/review` に外の依存を許すよう依存の表を変える必要がある（2026-12-09） |
| タスクバーのボタンの点滅（`flashing`）は ui の共通部品 `TaskButton` に置く | XP の部品は `ui/` に持つ決めごとに合わせる（2026-12-09） |
| 残量の分母は、自動 compact までの残り | 指揮役の推奨で進めてよいと決めた（2026-12-23） |
| 実装できるものから先に進め、人の評価が要る点は Issue に残す | 2026-12-23 |
| 人間の時間が取れない間は続けて進め、指揮役が判断できる点は区切りで見直して決め、Issue #426 に記録する | 2026-12-23。戻しやすく、狭いほうか今の作りにそろえるほうに倒す |

技術スタックや層の決めごと（Electron、`durun-os/` として新しく作る、MCP のツールは `durun-os` 1 つ、など）は設計書の「技術スタック」「層の構成」「MCP のツール」の節にある。

## 人間の好み（進め方）

- まず先行事例から学び、先行事例と新規設計を分けて説明する。
- UI/UX は人間が触って OK を出してから本実装に進む。手触りの指摘は細かく続くので、1 つずつ直して push し、短く返す。
- 画面の文言は AI くさくしない。項目名は名詞にし、説明は項目名に混ぜず `help`（左の欄）に書く。
- 返答は日本語で、結論から短く。選択肢は自信度 % つきで、判断材料を先に出してから聞く。
- 英語を直訳した造語を使わない。何をするかを説明する言葉で書く。
- 人間が同じ PC で作業しているので、本物のマウスやキーボードを動かす確かめ方はしない。
- 人間がいない間は、判断の要らない部分（設計済みのバックエンド）をサブエージェントに分けて進め、PR を分ける。

## 分かっている粗

- タブの列やグリッドそのもの（枝）を掴んで動かす手段が無い。ペインどうしの入れ替えも無い。
- ブラウザの道具の列が、狭い葉ではみ出して隣の窓に重なる。
- スキン: 98 のフォントは MS Sans Serif ではなく Tahoma と MS UI Gothic。XP のメニューとタブの影、98 のタスクバーの区切りの線とつまみが無い。壁紙の Bliss はグラデーション。
- 外の窓: 右クリックのメニューの最大化・最小化は効かない。外の窓の最小化は合成の操作で試していない。ホストへ戻すドラッグ（自由配置・ペイン・タブ・別の窓）は `DURUN_OS_EVAL_OUTER` の合成の操作で確かめたが、本物のマウスで、透明に近くした外の窓がポインタを受け続けるかは人間が確かめる。
- エージェントのアプリのコマンドは、本物のセッションからはまだ試していない。持つセッションには MCP を渡すようにしたので、session-check のコンテキストの項目が通れば同じ道で呼べる。キーのほうは、外へ出した窓の葉へは届かないまま。
- アプリが落ちたときの「再読み込み」の表示は、実機では壊れた保存値で 1 回見ただけ。
- 確認用に立てたサーバーが残ることがある。終わったら止める。
- コンテキストの画面とタスクバー、範囲 `os` の書く操作、待たせている送信と rewind の欄、要対応で答える行、レビューの依頼、プレビューは、撮った画面と試しの操作でだけ確かめている。手触りで決める点は Issue #425、狭く作った点は Issue #426。
- 普段アカウントを替える画面と、アカウントを足す画面が無い。身元を確かめる欄は会話ごとで、確かめても同じアカウントのほかの会話は待たせたまま。
- `send` は、その場で分かった失敗を `failed` で返す。driver が後から知らせる失敗（PATH に claude が無いなど）は、答えが `queued` のままで、アプリ「差分」は「送りました」と出して指摘を空にする（本文は会話の葉の「届かなかった送信」に残る）。
- 2 回目のレビューで、資料の小さな表や `*` の多い本文で画面が固まる・葉が落ちる、ほかの指摘が出ている（Issue #453）。
- 会話を足す上限が掛かるのは `context start` だけで、`context tell` で起こすと超えられる。人間が親の会話を破棄すると、子の深さが浅く数えられる。
- 「端末で続ける」で開く claude には、モデルと権限の指定を渡していない。
- 発言をストリームに返さないスラッシュコマンドがあると、「まだ届いていません」でアーカイブなどを断り続ける（止めれば解ける）。
- 窓が多くて隠れたタスクバーの段は、窓が点滅しても見えない。「»」のメニューは矢印キーで操作できない。
- 引き継ぎ: 前の会話に開いた「差分」の葉は次の会話に替わらない。残っているレビューの頼みは、次の会話に知らせない。前の会話が 5 秒以内に止まらないときの分岐はテストしていない。
- 本物の claude を起動する確かめ（`pnpm session-check` など）は、エージェントが走らせると auto モードに止められる。スクリプトを用意し、実行は人間に頼む。
- セッションの sdk の粗: `/compact` の送信は accepted で止まる（使うのに支障は無いので、このまま）。
- 会話を破棄しても、空のコンテキストと葉の書きかけが残る。題名を変えた会話は一覧の上へ動く。
- 使用量は、片方の区分しか出なかったり、割合が「—」になったりしうる。見ていない返答とエラーは、起こし直すと要対応から消える。
- 見るだけのセッション（単位 F）: 端末のターンの途中の書き足しは、セッション記録が変わるまで履歴に出ない。端末の claude が見えるまで引き取りを断る待ちの上限は 1 時間（人間が決めた）。Mac の止まり終え待ちと Terminal.app は実機で試していない。
- durun-os の端末（単位 K）: シェルの出力と、葉を閉じて開き直したときの流し直しは、別ポートのサーバーと Electron で撮って確かめた。本物の claude を端末で続ける session-check の項目は通っている。端末の TUI の中の `/clear`・`/branch`・`/resume` で id が変わっても、結び直さない。端末へはフックも MCP もまだ渡していない（渡す口 `--settings`・`--mcp-config` はある）。Mac の node-pty は試していない。

## 次にすること

1. 人間の確かめ（Issue #424。本物の claude、実機、本物のマウス）と、Issue #425（手触り）・#426（方針）で決まったことの反映。
2. 2 回目のレビューと画面の確かめの指摘の直し（Issue #453）と、指揮役が決めて実装に回した点（Issue #426。その場で失敗した送信の答え、`review request` で分岐点からの範囲を頼む、会話の返答の Markdown の整形）。
3. durun-dashboard から移す機能（`docs/dashboard-parity.md`）の残りのうち、土台があるもの: 「セッション」「資料」「レビューと PR」「タスク」「通知」「使用量」「アプリ」「ブラウザと端末」「設定と見た目」の節の「一部」の項目。テーマはデスクトップで実現するので作らない。
4. CodeMirror 6 の葉（差分のレビューに入れるときは、依存の表を変える）。

## まだ決めていないこと

- 推奨のまま進めた点と、決めていない方針（Issue #426。`tell` の許可、`start` の作業フォルダの範囲、effort と `@` の補完、使用量を取る手段、次に対応する MIDI の機器、消す操作と担当を外す道、`files` の読める範囲、Markdown のライブラリと mermaid、身元の確認を同じアカウントのほかの会話にも及ぼすかなど）。
- 画面の手触り（Issue #425。コンテキスト、要対応、送信欄、割り当て、使用量、エクスプローラー、レビューの依頼、狭い画面など）。
- 葉を休ませるまでの待ち時間（今は 5 分。コントロールパネルで変えられる）。
- 設定ファイルにある、スキーマに無いキーの扱い。案A（70%）ファイルに残して読まないだけ（今の実装、VS Code と同じ）／案B（30%）起動のときに消す。
- アプリが既定のキーを宣言する口（`CommandDecl.key`）と、外の窓の葉をキーの送り先として後回しにすることで良いか。
- URL に会話の id が無い MCP の入口（ペインの貸し先）にもトークンを付けるか（`headersHelper`）。
- Electron のメモリ（休ませる前で 600〜1050MB、休ませた後で約 510MB）を許容するか。
