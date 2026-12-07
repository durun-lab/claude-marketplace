# durun-os の引き継ぎ（2026-12-07）

## いまの状態

- main に入っているもの: 作業場のモック（シェル、デスクトップ、木の組み替え、外の窓、ペインの貸し出し）、XP と 98 のスキンと共通部品、設定の受け皿とコントロールパネル、イベントと差分の配信、コマンドとキー割り当て、葉を休ませる仕組みとエラー境界、ペインのスクリーンショットの直し。
- 人間が触って OK を出したのは 2026-12-07 の版まで（下の「人間が決めたこと」）。
- `pnpm check`（型検査と依存の向き）は通り、テストは 100 件すべて通る。
- 確かめ方は、`DURUN_OS_EVAL` の合成の操作と `DURUN_OS_SHOT` の画面。本物のマウスで確かめるのは人間。
- 木の版は 2。外へ出した窓は省ける項目 `outer` に持つ。設定は木とは別の `settings.json`（版 2）。
- 2 つ目のモック（ペインをセッションに貸す流れ）は、sandbox のサーバーとエージェント役のスクリプトで通しで動く。本物のセッションからは、まだ試していない。
- セッションの sdk（設計は `docs/session-sdk.md`）: 縦の 1 本と単位 A（索引）・B（送信の列）・C（確認待ちと答え）・E（フック）・G（OS の差）・I（画面）がブランチ `feature/durun-os-session-sdk` にある。本物の claude で `pnpm session-check` の 7 項目（基本、送信の状態、フック、確認待ちと答え、割り込み、再起動後の履歴、索引）が通った（2026-12-06）。テストは 172 件。
- 単位 D（compact・clear・fork・rewind、会話の id の列、情報の写し）はブランチ `feature/durun-os-session-ops`。`pnpm session-check` に 4 項目を足したが、本物ではまだ走らせていない。
- MIDI と OSC（設計は `docs/design.md` の「MIDI と OSC の実装」）: ブランチ `feature/durun-os-midi-osc`。MIDI は画面の Web MIDI（設定「MIDI」）、Launchpad X のプロファイルと LED の出力、OSC はサーバーの UDP（設定「OSC のポート」）、機器から confirm のコマンドを呼ぶ確認まで入った。偽の MIDIAccess と UDP のテストは通る（186 件）。本物の Launchpad X での確かめは人間が `README.md` の手順でする。
- アプリのコマンドを MCP の `durun-os <アプリ> <操作>` から呼ぶ中継と範囲 `os` は PR #381（`feature/durun-os-mcp-relay`）。sdk のブランチはその上に積んでいる。

## 再開のしかた

```
cd durun-os
pnpm install
pnpm check && pnpm test
pnpm sandbox
```

作業は main から新しいブランチを切って始める（`feature/...` か `fix/...`）。

- 人間が `pnpm sandbox`（ポート 7341）を開いていることが多い。自分で試すときは、ポートとデータを分けて起動する（`DURUN_OS_PORT=7351` など、`DURUN_OS_DATA_DIR`・`DURUN_OS_USER_DATA`・`CLAUDE_CONFIG_DIR` をジョブの一時ディレクトリへ）。人間に試してもらう窓も、人間の sandbox とは別のポートとデータで開く。
- 合成のポインタ操作は、`pointerdown` を掴む要素へ、`pointermove` と `pointerup` を `document.documentElement` へ送る（ドラッグ中に掴んだ要素が描き直されて消えるため）。撮るまでの待ちは `DURUN_OS_SHOT_DELAY`、窓の大きさを変えるのは `DURUN_OS_RESIZE`（README の環境変数の表）。
- 人間の sandbox が動いている間は、同じ worktree で `pnpm install` しない。動いている Electron のファイルを消してしまい、入れ直しが失敗する。
- 並行で PR を作ると、続けてマージしたときに衝突しやすい（`sdk/src/index.ts`、`system/src/apps.ts`、`main.ts`、`Shell.tsx`、`apps/notes`）。人間が上から順にマージするだけで済むよう、マージの順に積み上げ、各 PR の base をひとつ前のブランチにする。

## 置き場所

| もの | 場所 |
|---|---|
| 読む範囲の案内 | `durun-os/CLAUDE.md`、アプリは `apps/CLAUDE.md`（起動と試し方は `durun-os/README.md`） |
| 設計書 | `durun-os/docs/design.md` |
| コンテキスト | 設計は `durun-os/docs/context.md`（人間が決めたことは末尾、実装で決めたことは「実装の順番」の下）。権威は `server/src/contexts.ts`（表は `contextStore.ts`、命令は `contextCommands.ts`、HTTP は `contextsHttp.ts`）、型は `sdk/src/contexts.ts`、画面は `apps/context/` と `apps/doc/`、葉の置き場所は `system/src/layout.ts` の `intentPlace` |
| 用語集 | `durun-os/docs/glossary.md`（木・葉・デスクトップ・持つセッションなどの言葉と識別子） |
| 木の操作（素の TS） | `system/src/layout.ts`（アクション、外の窓）、`tree.ts`、`containers.ts`、`arrange.ts`（整列、追従、空き） |
| 葉の生かし方 | `system/src/apps.ts`（置き場、hidden と suspended、エラー境界、起きている葉の判定） |
| 設定 | `system/src/settings.ts`（システムの項目のスキーマ）、アプリはマニフェストの `settings`、保存はメイン、画面は `apps/control-panel/` |
| コマンドとキー | system のコマンドの登録と割り当て表（`when` 付き）、アプリのコマンドは `Mounted.commands` |
| 認証の仲介 | 保存と許可はメインの `secrets.ts`・`auth.ts`、中継はサーバーの `authBroker.ts`、アプリの口は sdk の `host.auth`（`auth` と `auth.manage`）、画面は `apps/control-panel/src/auth.tsx`。設計は design.md の「認証情報」 |
| MCP の命令 | `server/src/commands.ts`（表と help）、`appCommands.ts`（アプリと os の命令）、`hostLink.ts`（ホストとの 1 本の道）、ホストの `commandLink.ts`、画面の `shell/src/commands.ts` の `startAgentCommands` |
| イベントと差分 | `server/src/` の bus（SSE）、ホストの `busLink.ts`、sdk の `ctx.events` と `ctx.host.resources` |
| スキンと部品 | `ui/src/`（`base.css`、`skins/xp.css`・`skins/98.css`、部品の `*.tsx`）、見本は `apps/ui-gallery/` |
| シェル | `shell/src/drag.ts`、`regions.ts`、`Frame.tsx`・`Node.tsx`・`Leaf.tsx`・`Taskbar.tsx`・`menus.ts` |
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
- 本物の claude を起動する確かめ（`pnpm session-check` など）は、エージェントが走らせると auto モードに止められる。スクリプトを用意し、実行は request_command で人間に頼む。
- セッションの sdk の粗: 質問の選択肢を画面で選ぶ口、clear のボタン、rewind の行き先を選ぶ画面は未実装。スラッシュコマンドの一覧（`commands`）と `setModel` も未実装。`sessions.watch` に購読を外す口が無い。
- 見るだけのセッション（単位 F）: 端末のターンの途中の書き足しは、セッション記録が変わるまで履歴に出ない。引き取りの session-check の項目は、本物の端末が開いて人間が `/exit` を打つ手順を含むので、まだ走らせていない。Mac の止まり終え待ち（`caffeinate -w`）と Terminal.app は実機で試していない。
- durun-os の端末（単位 K）: シェルの出力と、葉を閉じて開き直したときの流し直しは、別ポートのサーバーと Electron で撮って確かめた。本物の claude を端末で続ける session-check の項目は、まだ走らせていない。端末の TUI の中の `/clear`・`/branch`・`/resume` で id が変わっても、結び直さない。端末へはフックも MCP もまだ渡していない（渡す口 `--settings`・`--mcp-config` はある）。Mac の node-pty は試していない。

## 次にすること

1. 人間が触った結果を反映する。
2. 人間に決めてもらうこと（下の「まだ決めていないこと」）を、判断材料を添えて聞く。
3. 会話を durun-os のサーバーにつなぐのは、持つセッションだけにした（起動の `mcpServers` に `/mcp/<会話の id>`）。外の端末のセッションはつながない。`pnpm session-check` に足したコンテキストの 2 項目を、人間に走らせてもらう。
4. 互換のチャットにセッション 1 つだけを出す道（2 つ目のモックの課題）。
5. その次のモック（xterm.js と CodeMirror 6 の葉、アプリの差し替え）。開発中のアプリの差し替えは `DURUN_OS_DEV=1` で動く（`hosts/electron/appBuild.ts`、`system/src/devReload.ts`、設計は design.md の「アプリの差し替え」）。
6. 範囲 `os` の書く操作（窓を開く・閉じる・デスクトップを移る）。入れ子の引数の渡し方を決めてから。
7. セッションの sdk の単位（`docs/session-sdk.md` の「実装の順番」）は、D（compact・clear・fork・rewind と同一性）、F（見るだけのセッション、引き取り）、H（環境に置くもの）、J（アカウント）、K（durun-os の端末）まで main に入っている。session-check に足した項目のうち本物で走らせていないものは、人間に走らせてもらう。
8. MIDI と OSC の残り: 割り当ての保存と編集の画面、MIDI learn（Ableton の MIDI Map に倣う）、アプリのコマンドが返す状態（`Command.state` のアプリ側の口）、OSC の送り返し、Launchpad X 以外のプロファイル（DJ コントローラ）、外へ出した窓の葉へ機器の入力を届ける道。
9. コンテキスト（設計は `docs/context.md`）。縦に通す 1 本はブランチ `feature/durun-os-context-slice`。次は「実装の順番」の 2 の単位（タスク、メモ、外の参照、会話を足す、読む命令など）を並べて任せる。残量は表示だけで、知らせも制御もしない。

## まだ決めていないこと

- 葉を休ませるまでの待ち時間（今は 5 分。コントロールパネルで変えられる）。
- 設定ファイルにある、スキーマに無いキーの扱い。案A（70%）ファイルに残して読まないだけ（今の実装、VS Code と同じ）／案B（30%）起動のときに消す。
- アプリが既定のキーを宣言する口（`CommandDecl.key`）と、外の窓の葉をキーの送り先として後回しにすることで良いか。
- MCP の入口にもトークンを付けるか（`headersHelper`）。
- Electron のメモリ（休ませる前で 600〜1050MB、休ませた後で約 510MB）を許容するか。
