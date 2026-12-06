# コンテキストの設計（案）

1 つの仕事に属する会話・資料・タスク・メモ・外の参照を束ねる「コンテキスト」の設計。まだ案で、実装していない。人間に決めてもらうことは末尾の節にまとめた。

用語は `glossary.md` に従い、利用者に見える単位を「会話」、Claude Code のプロセスや session id を「セッション」と書く。Claude の「コンテキストウィンドウ」は省かずにそう書き、「コンテキスト」だけではこの文書の束を指す（「用語」の節）。

## 中心の判断

| 点 | 案 |
|---|---|
| 持ち主 | サーバーが権威を持つ。会話の表と同じ SQLite に置き、資源 `contexts` と `context/<id>` として rev つきで配る |
| 属するもの | 会話、資料、外の参照（PR・JIRA など）、タスク、メモと決めたこと、引き継ぎの記録 |
| 木との関係 | 葉が Intent の `context` でコンテキストを指す。コンテキストは木を参照しない。木の権威はメインのままにする |
| デスクトップとの関係 | 1 つのデスクトップに複数のコンテキストを置ける。コンテキストはデスクトップに属さない |
| 会話との関係 | 会話は必ず 1 つのコンテキストに属する。会話を単体で始めると、会話 1 つだけのコンテキストができる |
| 協調 | 同じコンテキストの会話は、資料・タスク・メモを共有する。履歴は共有しない |
| 引き継ぎ | 既定は同じ会話の中で進める。`/clear` で session id を替え、サーバーが組み立てた最初の発言を送る |
| 画面 | アプリ「コンテキスト」を葉として置く。人間が会話の隣にタイルで並べる |

durun-dashboard では、資料・バッジ・PR の担当・タスクがセッションに付いていた。そのため引き継ぎのたびに付け替えが要り、付け替えていないもの（資料、バッジ、PR の担当）が残った。束ねる先をコンテキストにすれば、引き継ぎで付け替えるものは無くなる。

## 先行事例

出典は末尾に並べた。公式の文書を開いて確かめた範囲だけを書き、確かめられなかった点は「未確認」とした。

### 仕事の束と窓

| 事例 | 確かめたこと | 採るもの | 避けるもの |
|---|---|---|---|
| Eclipse Mylyn | タスクを有効にすると、触った要素がタスクコンテキストに入る。無効にすると開いていたエディタが全部閉じ、有効にし直すと開き直る。コンテキストはタスクへの添付として共有できる | 閉じると窓を片付け、開き直すと元に戻る | 操作を見張って中身を自動で決めること（関心度）。資料は会話か人間が明示して足す |
| JetBrains のタスクとコンテキスト | コンテキストは開いていたタブ・ブックマーク・ブレークポイント。タスクに変更リストとブランチを作れる。タスクを開くときに今のタブを全部閉じる指定がある | 仕事の束に、窓の組と VCS のブランチを結ぶ | 未確認: タスクの切り替えで自動で保存・復元するか |
| VS Code のワークスペース | 窓とワークスペースは 1 対 1。フォルダごとに、開いていたファイルとエディタの配置を覚えて戻す。プロファイル（設定の組）はワークスペースとは別 | 配置の復元を束ごとに持つ。設定と束を分ける | 窓と 1 対 1 にすること。durun-os は 1 つのデスクトップに複数の仕事を並べる |
| macOS のステージマネージャ | 窓をドラッグして組に足し、戻して外す。組に切り替えると、組の窓がまとめて前に出る | 同じコンテキストの窓をまとめて前に出す | 未確認: デスクトップとの関係、組が保存されるか |
| Arc の Spaces | 未確認（公式のヘルプを開けなかった） | — | — |

### 複数のエージェントの文脈

| 事例 | 確かめたこと | 採るもの | 避けるもの |
|---|---|---|---|
| Claude Code のサブエージェント | 親の会話の履歴を持たずに始まり、親に返るのは最後の報告だけ。ファイルのぶつかりは worktree で分ける | 会話どうしは履歴を共有しない。渡すのは書いた文だけ。書く会話は worktree で分ける | — |
| Claude Code の agent teams（実験的） | 共有のタスクリスト（3 つの状態と依存）とメールボックスを持つ。タスクの取り合いはファイルロックで防ぐ。同じファイルを 2 つが書くと上書きになるので、ファイルの持ち主を分けるよう書かれている。リードは交代できない | タスクを 1 枚にして共有する。取る操作を排他にする。状態は 3 つ | リードを固定すること。各プロセスが JSON のファイルを直に書くこと（サーバーを通す） |
| Claude Code の compact と Agent SDK のセッション | compact は要約を残すが、序盤の細かい指示は失われうる。セッションが保つのは会話で、ファイルではない。結果を新しいセッションのプロンプトに渡すほうが堅いことが多い、と書かれている | 長く効かせる決まりは会話の外に置く。引き継ぎは新しい session id への最初の発言で渡す | 何が残るかを握れない要約に頼ること |
| OpenAI Swarm と Agents SDK の handoff | 既定では会話の履歴の全部が次のエージェントに渡る。`input_filter` で絞れる。`context` はアプリの側の状態で、履歴とは別 | 渡す中身を絞る口を持つ。アプリの側の状態と会話の履歴を分ける | 履歴を丸ごと渡すこと（コンテキストウィンドウが空かない） |
| LangGraph | checkpointer はスレッドごとの状態を保存する。Store はスレッドをまたぐ値を持つ。状態のキーごとに、同時の更新の合流の決まり（reducer）を持つ | 会話ごとの状態と、会話をまたぐ状態を分ける。項目の種類ごとに合流の決まりを決める（メモは追記、タスクは id ごとの更新） | 未確認: 合流の決まりが無いキーに並列で書いたときの動き |
| CrewAI の Memory | 保存のときに LLM が領域・分類・重要度を決め、似た記録があれば残すか書き換えるかも LLM が決める。領域は木で分ける | 領域をコンテキストごとに分ける | 分類と統合を LLM に任せる保存。何が残るかを握れない |
| Anthropic の記事 2 本 | 長い仕事では、エージェントがコンテキストウィンドウの外にメモを書き続ける。上限に近づいたら、きれいな文脈の新しいエージェントに引き継ぐ。成果物は外に書き、軽い参照だけを返す | メモと決めたことを、ふだんからコンテキストに書かせる。引き継ぎで渡すのは題名と読み方で、中身は読ませる | — |

### durun-dashboard

| もの | いまの作り | 採るもの | 避けるもの |
|---|---|---|---|
| 引き継ぎ（`server/handover.ts`、`workflow.ts` の `renewWorkflowSession`） | 人間の操作でだけ始まる。新しいセッションを起動し、子のセッションの親とタスクを付け替え、前のセッションを片付ける。要約は渡さない | 子とタスクを次へ渡す | 資料・バッジ・PR の担当が前のセッションに残ること。要約なしで白紙から始めること |
| 複製へ写す（`store.ts` の `moveSession`） | `--resume` が別の id を作ったとき、設定を丸ごと写す | — | 後から追って写すこと。durun-os は会話の id が変わらないので要らない |
| タスク（`server/agentTasks.ts`） | セッションごとの木。状態は 3 つ。親・待ち合い・チケット・任せた先を持つ | 木と 3 つの状態、チケットとの結び付き | セッションごとに持つこと。任せるたびに手順を子へ移す処理が要る |
| PR の担当（`server/prOwner.ts`、`ticketSessions.ts`） | 担当は、人間の上書き、PR を作ったセッション、タスクにしたセッションの順で決まる。担当がほかにいる PR のタスクは進行中にできず、担当へ回すよう返す。レビューは担当へ届く | 担当を 1 つに決める順と、担当でない会話を断る理由を返す作り | 表を持たず、毎回バッジを突き合わせて計算すること |
| 資料（`present`）とバッジ | 資料はセッションの id に 1 つずつ結ぶ。バッジはタスク・人間の指定・発言に出た URL・ブランチから毎回作る | 資料とバッジの材料 | セッションに結ぶこと |
| テーマ | セッションに付く文字列。資料やタスクを束ねる実体ではない | — | durun-os ではデスクトップが代わりになる |
| コンテキストウィンドウの残量 | 表示にだけ使う。引き継ぎのきっかけにはしていない | 残量の測り方 | — |

## コンテキストの定義

### 属するもの

| もの | 中身 | 合流の決まり |
|---|---|---|
| 会話 | 会話の id、役割の名前、始めた送り手、加わった時刻 | id ごとの更新 |
| 資料 | 開き直す Intent と題名。present で渡した本文は、データディレクトリにファイルとして置く | id ごとの更新 |
| 外の参照 | PR・JIRA・URL。Intent と題名に加えて、担当の会話を 1 つ持てる | id ごとの更新。担当は空のときだけ取れる |
| タスク | 題名、状態（3 つ）、親、待っているタスク、結び付く参照、担当の会話 | id ごとの更新。担当は空のときだけ取れる |
| メモと決めたこと | 本文、種類（メモ・決めたこと）、書いた送り手、時刻 | 追記だけ |
| 引き継ぎの記録 | どの会話の、どの session id から、いつ、誰が始めたか。引き継ぎ書の本文 | 追記だけ |

資料と外の参照は、どちらも「Intent で開けるもの」なので 1 つの列（`refs`）に持ち、種類で分ける。durun-dashboard のバッジは、この列から描く。

### 持ち主

```mermaid
flowchart LR
  subgraph server["サーバー（権威）"]
    ctx["contexts の表"]
    conv["会話の表と segments"]
    ctx -- "会話の id" --> conv
  end
  subgraph main["Electron のメイン（権威）"]
    tree["レイアウトの木"]
    shelf["しまった配置"]
  end
  subgraph app["画面"]
    leaf["葉: Intent に context"]
    view["アプリ「コンテキスト」"]
  end
  tree --> leaf
  leaf -. "コンテキストの id で指す" .-> ctx
  ctx -- "資源 contexts と context/id の差分" --> view
  shelf -. "コンテキストの id をキーにする" .-> ctx
```

- コンテキストの中身はサーバーが持つ。MCP の命令も画面の操作も、サーバーの 1 つの口に届く。会話の表と同じ `~/.durun-os/` の SQLite に表を足すので、「環境に置くもの」の (a) に収まる。
- 木はメインが持つ。葉の Intent に `context` を足し、葉がどのコンテキストのものかを示す。サーバーは木を読まず、メインはコンテキストの中身を書かない。
- 閉じたコンテキストの窓の配置は、メインが木の文書の省ける項目に持つ（外の窓の `outer` と同じ持ち方）。

### デスクトップとの関係

判断材料。

- 人間が決めたこと: テーマは作らず、デスクトップが代わりになる。仕事は、デスクトップの中に会話をいくつか立て、資料を並べて進める。
- durun-dashboard では 1 つのテーマに複数の PR や課題の仕事が並んでいた。テーマをデスクトップに置き換えると、1 つのデスクトップに複数の仕事が並ぶ。
- 木の権威はメイン、コンテキストの権威はサーバーにある。互いを参照し合うと、片方が起き直したときに食い違う。

| 案 | 内容 | 自信度 |
|---|---|---|
| A | 葉がコンテキストを指すだけにする。1 つのデスクトップに複数のコンテキストを置け、葉を別のデスクトップへ動かすのも止めない。新しいコンテキストは今のデスクトップに開く | 70% |
| B | デスクトップ 1 つにコンテキスト 1 つ。デスクトップを切り替えると仕事が切り替わる（VS Code の窓とワークスペースと同じ） | 25% |
| C | コンテキストが「置かれているデスクトップ」を持ち、またがせない | 15% |

推奨は A。デスクトップごとのコンテキストの一覧は、そのデスクトップにある葉から計算する。B は作りが小さいが、同じテーマの 2 つの PR を並べて見られない。

### 会話とコンテキストの数

| 案 | 内容 | 自信度 |
|---|---|---|
| A | 会話は必ず 1 つのコンテキストに属する。単体で始めた会話には、会話 1 つだけのコンテキストを作る | 65% |
| B | コンテキストに属さない会話を許す | 35% |

推奨は A。資料とタスクの付け先が常にあり、「会話に付けるか、コンテキストに付けるか」の分かれ道ができない。単体の会話の体験が、そのままコンテキストの最小の形になる。見るだけの会話には作らず、引き取ったときに作る。

## 体験の流れ

```mermaid
sequenceDiagram
  actor H as 人間
  participant M as 画面とメイン
  participant S as サーバー
  participant A as 会話 1
  participant B as 会話 2
  H->>M: コンテキストを作る
  M->>S: create
  H->>M: 会話を始める
  M->>S: start（コンテキストの id つき）
  S->>A: 起動する
  A->>S: durun-os context open（資料）
  S->>M: Intent（context つき）
  Note over M: 同じコンテキストの葉の隣に開く
  H->>M: 2 つ目の会話を足す
  S->>B: 起動し、要約を最初の発言で渡す
  B->>S: durun-os context claim-task
  B->>S: durun-os context tell
  S->>A: 送信の列から届ける
  S->>M: 会話 1 の残量がしきい値を下回った
  H->>M: 引き継ぐ
  S->>A: 引き継ぎ書を書かせる
  A->>S: durun-os context handover（引き継ぎ書）
  S->>A: /clear の後、最初の発言を送る
  H->>M: 閉じる
  M->>S: close（会話を止める）
  Note over M: 葉を外し、配置をしまう
  H->>M: 開き直す
  Note over M: 配置を戻す
```

- 資料を開く命令は、durun-dashboard の `present` に当たる。サーバーが資料の列に足してから Intent を出すので、人間が葉を閉じても資料は残り、アプリ「コンテキスト」から開き直せる。
- 人間が手で開いた葉は、葉のメニューからコンテキストに入れる。
- 開き直しただけでは会話を起動しない。発言を送ったときに、送信の列が `resume` する（session-sdk.md の今の動き）。

## 引き継ぎ

### 渡すもの

コンテキストに付いているものは、付け替えずにそのまま次の session id から読める。サーバーが最初の発言を組み立てて渡すのは、次の読み方だけにする。

| 渡すもの | 最初の発言に載せる形 |
|---|---|
| コンテキストの名前と目的 | 本文 |
| 引き継ぎ書（前の session が書いた、いまの状況と次の一手） | 本文 |
| 決めたこと | 本文。多ければ新しい順に切り、残りは命令で読ませる |
| 自分が担当のタスク | 題名と状態 |
| 資料と外の参照 | 題名と種類だけ。中身は開いて読ませる |
| 前の session の履歴 | 載せない。`durun-os context history` で読めると書く |

引き継ぎ書を書けないとき（コンテキストウィンドウが尽きて発言を受け付けない、プロセスが落ちた）は、引き継ぎ書なしで渡す。そのときも困らないよう、メモと決めたことをふだんからコンテキストに書かせる。書かせる指示は、会話の最初の発言に入れる。

### 始める人

入口は 1 つの操作（`handover`）にまとめ、始め方だけを分ける。

| 始め方 | 動き |
|---|---|
| 人間 | アプリ「コンテキスト」か会話の窓のメニューから始める |
| 会話自身 | 区切りのよいところで `durun-os context handover` を呼ぶ。引き継ぎ書を引数で渡す |
| 残量のしきい値 | サーバーが人間に知らせる。始めるのは人間 |

しきい値で自動的に始める道は、既定では持たない。ターンの途中で切ると仕事が途切れ、引き継ぎ書の質も人間が見ていないためである。自動にするかは人間に決めてもらう。

残量は、会話の値にコンテキストウィンドウの使用量として足す。durun-dashboard は statusline と会話ログから測っているが、durun-os は statusline を足さない（「環境に置くもの」）。Agent SDK のストリームから使用量を読めるかは未確認で、実装の前に確かめる。

### 手順

1. ターンの途中なら終わるのを待つ。急ぐときは人間が割り込む。
2. 人間が始めたときは、会話に引き継ぎ書を書かせる発言を送り、`durun-os context handover` が呼ばれるのを待つ。期限を過ぎたら引き継ぎ書なしで進める。
3. 引き継ぎの記録をコンテキストに書く。
4. `/clear` を送信の列に載せ、続けて最初の発言を載せる。
5. 新しい session id の `init` が届いたら、記録に書き足す。

### compact・clear・fork との違い

| 操作 | session id | 次に渡るもの | 使いどころ |
|---|---|---|---|
| compact | 変わらない | Claude Code が作る要約。中身は握れない | 同じ話を続ける |
| clear | 変わる（同じ会話に連ねる） | 何も渡らない | 話を変える |
| fork | 新しい会話 | 履歴の全部。コンテキストウィンドウは空かない | 途中から別の案を試す |
| 引き継ぎ（既定） | 変わる（同じ会話に連ねる） | サーバーが組み立てた最初の発言 | 同じ仕事を、空いたコンテキストウィンドウで続ける |
| 引き継ぎ（別の会話） | 新しい会話 | 同じ | 前の会話を残して聞き直したい、役割を分けたい |

既定の引き継ぎは「最初の発言つきの clear」で、会話の id が変わらない。窓、`labels`、MCP の URL、タスクと PR の担当、会話が始めたほかの会話との関係が、そのまま残る。segments に区切りが 1 つ増え、履歴には引き継ぎの区切りを出す。

別の会話として引き継ぐ形は、rewind の `as: 'inPlace' | 'fork'` と同じ語彙で `as: 'inPlace' | 'new'` と選べるようにする。そのときだけ、タスクと PR の担当を新しい会話へ付け替え、前の会話を止める。

## 協調

### 共有するもの

| もの | 共有の仕方 |
|---|---|
| 資料・外の参照・タスク・メモ | 同じコンテキストの会話は、どれも読み書きできる。書いた送り手を残す |
| 変わったことの知らせ | イベント `context.changed` と資源の差分。会話へは勝手に発言として流さない。会話は `durun-os context show` で読み直す |
| 会話どうしの発言 | `durun-os context tell` が相手の送信の列に入れる。送り手は `agent` と会話の id |
| 履歴 | 共有しない。読みたいときは `durun-os context history` で相手の履歴を読む |

2 つ目の会話を足すときは、サーバーが最初の発言にコンテキストの要約を載せる。引き継ぎで渡すものと同じ組み立てを使う。

### 書き込みのぶつかり

| ぶつかる場所 | 扱い | 先例 |
|---|---|---|
| コンテキストの中身 | サーバーが 1 つの口で順に当てる。タスクと参照の担当は、空のときだけ取れる | agent teams のタスクの取り合い |
| 同じ PR・同じブランチ | 外の参照に担当の会話を 1 つ決める。担当でない会話がその参照のタスクを進行中にしようとしたら断り、担当へ `tell` するよう理由を返す。担当が始めた会話は進めてよい | durun-dashboard の `ownerOf`・`ownedElsewhere`・`actsFor` |
| 同じファイル（同じ作業ディレクトリ） | 同じ作業ディレクトリに書く会話が 2 つになる始め方では、2 つ目を git の worktree で始めるのを既定にする。読むだけの役割（調査、レビュー）は同じ場所でよい | Claude Code の `isolation: worktree`、agent teams の注意書き |
| 同じ会話ログ | コンテキストでは扱わない。書き手を会話ごとに 1 つにする今の決まりのまま | session-sdk.md の「書き手」 |

### 「セッションの交通整理」との関係

design.md の「セッションの交通整理」は、1 つの会話への送信の順番（FIFO、送り手の印、人間の優先）を決めている。コンテキストはその 1 つ上で、会話と会話のあいだの担当を決める。会話どうしの発言は新しい道を作らず、同じ送信の列を通す。

担当の印で足りなくなったら、design.md と同じく期限付きの貸し出し（Lease）に進める。止まった会話が担当を持ったままになる問題が先に出るはずで、そのときは期限と、古い担当の書き込みを弾く番号を足す。

## 画面

| 案 | 内容 | 自信度 |
|---|---|---|
| A | アプリ「コンテキスト」を葉として置く。会話の隣にタイルで並べるのは人間 | 75% |
| B | 会話の窓の脇に欄を出す | 15% |
| C | タスクバーを主にする（コンテキストごとにボタンをまとめ、押すと一覧が出る） | 10% |

推奨は A。durun-os では情報の置き場所は葉で、並べ方は人間が木で決める。B は会話が 2 つあると同じ欄が 2 つ出て、会話のアプリがほかの資源を描くことになる。

A に、次の 2 つを小さく足す。

- 会話の窓の見出しに、コンテキストの名前を出す（枠に渡す値を 1 つ足すだけ）。
- タスクバーで、同じコンテキストの窓のボタンを隣に寄せる。押すと、そのコンテキストの窓がまとめて前に出る（XP のタスクバーのグループ化、ステージマネージャの組）。これは後回しにできる。

アプリ「コンテキスト」の項目名は名詞だけにする。

| 欄 | 出すもの |
|---|---|
| 会話 | 題名、状態、役割、残量 |
| タスク | 木、状態、担当 |
| 資料 | 題名。押すと葉を開く |
| リンク | PR・JIRA などの外の参照。状態と担当 |
| メモ | 決めたことを先に、メモを後に |

操作は「引き継ぐ」「会話を足す」「閉じる」の 3 つ。説明は項目名に混ぜず、`help` に書く。

## API の骨格

型は `sdk/src/contexts.ts` に置く。`server` は型だけを読み、`apps/*` は sdk だけに依存する。依存の向きの表（`scripts/check-deps.mjs`）は変えない。

```ts
export type ContextId = string;
export type ContextRefId = string;
export type ContextTaskId = string;

/** 資源 contexts の 1 行。一覧とタスクバーに使う。 */
export type ContextSummary = {
  id: ContextId; name: string; state: 'open' | 'closed';
  conversations: ConversationId[];
  tasks: { completed: number; total: number };
  updatedAt: number;
};

/** 資源 context/<id> の中身。 */
export type Context = ContextSummary & {
  goal: string;
  members: ContextMember[];
  refs: ContextRef[];
  tasks: ContextTask[];
  notes: ContextNote[];
  handovers: Handover[];
};

export type ContextMember = { conversation: ConversationId; role?: string; startedBy: Sender; joinedAt: number; leftAt?: number };
/** 資料（doc）と外の参照（link）。どちらも Intent で開く。 */
export type ContextRef = {
  id: ContextRefId; kind: 'doc' | 'link'; intent: Intent; title: string;
  /** 外の参照の担当。空のときだけ取れる。 */
  owner?: ConversationId;
  addedBy: Sender; addedAt: number;
};
export type ContextTask = {
  id: ContextTaskId; title: string; state: 'pending' | 'in_progress' | 'completed';
  parent?: ContextTaskId; blockedBy?: ContextTaskId[]; ref?: ContextRefId;
  assignee?: ConversationId;
};
export type ContextNote = { id: string; kind: 'note' | 'decision'; text: string; by: Sender; at: number };
export type Handover = {
  id: string; conversation: ConversationId; as: 'inPlace' | 'new';
  /** 前と次の Claude Code の session id。次は init が届いてから入る。 */
  from: string; to?: string;
  /** as が new のときの、次の会話。 */
  next?: ConversationId;
  note?: string; startedBy: Sender; at: number;
};

/** capability contexts。読むだけ。 */
export type ContextsHost = {
  list: () => Promise<ContextSummary[]>;
  watch: (w: ResourceWatcher<ContextSummary[], { upsert: ContextSummary[]; remove: ContextId[] }>) => void;
  read: (id: ContextId) => Promise<Context>;
  watchOne: (id: ContextId, w: ResourceWatcher<Context, ContextPatch>) => void;
};

/** capability contexts.control。書く操作を足す。 */
export type ContextsControl = {
  create: (opts: { name: string; goal?: string }) => Promise<Context>;
  update: (id: ContextId, patch: { name?: string; goal?: string }) => Promise<void>;
  close: (id: ContextId) => Promise<void>;
  reopen: (id: ContextId) => Promise<void>;
  /** コンテキストの中で会話を始める。最初の発言に要約が載る。 */
  start: (id: ContextId, opts: StartOptions & { role?: string; worktree?: boolean }) => Promise<Conversation>;
  move: (conversation: ConversationId, to: ContextId) => Promise<void>;
  addRef: (id: ContextId, ref: { kind: 'doc' | 'link'; intent: Intent; title: string }) => Promise<ContextRef>;
  removeRef: (id: ContextId, ref: ContextRefId) => Promise<void>;
  setOwner: (id: ContextId, ref: ContextRefId, owner: ConversationId | undefined) => Promise<void>;
  setTasks: (id: ContextId, tasks: Partial<ContextTask>[]) => Promise<ContextTask[]>;
  note: (id: ContextId, note: { kind: 'note' | 'decision'; text: string }) => Promise<void>;
  handover: (conversation: ConversationId, opts?: { as?: 'inPlace' | 'new'; note?: string }) => Promise<Handover>;
};
```

既にある型へ足すもの。

| 型 | 足すもの |
|---|---|
| `Intent` | `context?: ContextId`。葉がどのコンテキストのものかを示す。`open` に渡すと、同じコンテキストの葉の隣に開く |
| `Conversation` | `context: ContextId` と、コンテキストウィンドウの使用量 `contextWindow?: { used: number; size: number }` |
| `Op`（`Can` のキー） | `handover`。断る理由（ターンの途中、見るだけの会話）を値で配る |
| `Capability` | `contexts`、`contexts.control` |
| `Item` の `kind` | `handover`。履歴に引き継ぎの区切りを出す |

### 資源とイベント

| 資源 | 全量 | 差分 |
|---|---|---|
| `contexts` | `ContextSummary[]` | `{upsert, remove}` |
| `context/<id>` | `Context` | 列ごとの `{upsert, remove}`（メモと引き継ぎの記録は `append`） |

どちらも今の資源と同じく rev を持ち、版が飛んだら全量を取り直す。変わるとイベント `context.changed` を流す。会話が属するコンテキストを替えたときは、`conversations` の差分にも出る。

### MCP の命令

範囲は `context`。アプリ「コンテキスト」の id と同じ名前にして、範囲の決まり（アプリの id か `os`）を守る。答えるのはサーバーで、葉が起きていなくても呼べる（`browser` の命令をメインが答えるのと同じ扱い）。

| 操作 | すること | durun-dashboard で当たるもの |
|---|---|---|
| `show` | 自分のコンテキストの要約を読む（名前、目的、会話、タスク、資料の題名、決めたこと） | `list_sessions`・`list_tasks`・`ticket_sessions` |
| `open` | 資料を足して葉を開く。本文かファイルか URL を渡す | `present` |
| `link` | 外の参照を足す。担当を取る | `set_task` の jira、バッジ |
| `set-tasks` | タスクを足す・変える | `create_tasks`・`update_tasks` |
| `claim-task` | 担当が空のタスクを取る | — |
| `note` | メモか決めたことを書く | — |
| `tell` | 同じコンテキストの会話へ発言を送る | `send_to_session` |
| `start` | 同じコンテキストに会話を足す | `start_session` |
| `history` | 同じコンテキストの会話の履歴を読む。引き継ぎの前の session も読める | — |
| `handover` | 引き継ぎを始める。引き継ぎ書を渡す | — |
| `rename` | 名前と目的を変える | `set_task` の theme と title |

呼び手の会話は MCP の URL に入れた会話の id で決め、その会話のコンテキストだけを触らせる。会話を durun-os のサーバーにつなぐ方法そのものは人間が設計することになっていて（handoff.md）、この設計はその上に載る。

## 用語

「コンテキスト」は Claude の「コンテキストウィンドウ」と紛れる。文書とコードでは次のように書き分ける。

| 指すもの | 文書 | 識別子 |
|---|---|---|
| この文書の束 | コンテキスト | `Context`、`ContextId`、資源 `contexts` |
| Claude が一度に読める量 | コンテキストウィンドウ（省かない） | `contextWindow` |
| その残り | 残量 | `contextWindow.size` から `contextWindow.used` を引いた値 |

用語集に足す行の案。

| 用語 | 識別子 | 意味 |
|---|---|---|
| コンテキスト | `Context`、`ContextId` | 1 つの仕事に属する会話・資料・外の参照・タスク・メモの束。サーバーが持ち、葉は Intent の `context` で指す。Claude の「コンテキストウィンドウ」とは別で、そちらは省かずに書く |
| 資料 | `ContextRef`（`kind: 'doc'`） | コンテキストに属する、Intent で開けるもの。葉を閉じても残る |
| 外の参照 | `ContextRef`（`kind: 'link'`） | PR・JIRA・URL。担当の会話を 1 つ持てる |
| 引き継ぎ | `handover`、`Handover` | コンテキストウィンドウを空けるために session id を替え、サーバーが組み立てた最初の発言で同じ仕事を続けさせること。「引き取り」（`adopt`）とは別 |

画面の呼び名は 2 案ある。

| 案 | 束の呼び名 | 残量の項目名 | 自信度 |
|---|---|---|---|
| A | コンテキスト | 残量 | 55% |
| B | 仕事 | コンテキスト | 35% |

推奨は A。文書・コード・画面で同じ言葉になる。残量の項目名から「コンテキスト」を外せば、画面で 2 つが並ぶことはない。Claude Code の表示に慣れた人は、残量を「コンテキスト」と呼ぶほうが自然なので、B も成り立つ。

「引き継ぎ」と「引き取り」は字が近い。紛れるなら、画面の操作名を「引き継ぐ」から「続きを新しく始める」のような別の言い方に替える。

## 人間に決めてもらうこと

判断材料は各節に書いた。ここは一覧だけにする。

| 番号 | 決めること | 案と自信度 | 節 |
|---|---|---|---|
| 1 | デスクトップとの関係 | A 葉が指すだけで、デスクトップに複数置ける（70%）／B デスクトップと 1 対 1（25%）／C 置かれるデスクトップを持ち、またがせない（15%） | デスクトップとの関係 |
| 2 | 会話は必ずコンテキストに属するか | A 属する。単体の会話にも作る（65%）／B 属さない会話を許す（35%） | 会話とコンテキストの数 |
| 3 | 引き継ぎの既定の形 | A 同じ会話の中で進める（65%）／B 新しい会話を作る（35%） | compact・clear・fork との違い |
| 4 | 残量のしきい値で何をするか | A 人間に知らせるだけ（70%）／B 自動で始める（25%）。しきい値の値も決める | 始める人 |
| 5 | 同じ作業ディレクトリに書く 2 つ目の会話 | A worktree で始めるのを既定にする（60%）／B 知らせるだけ（35%） | 書き込みのぶつかり |
| 6 | 情報を束ねて見せる場所 | A アプリを葉として置く（75%）／B 会話の窓の脇（15%）／C タスクバー（10%） | 画面 |
| 7 | 画面の呼び名 | A 束は「コンテキスト」、残量は「残量」（55%）／B 束は「仕事」、残量は「コンテキスト」（35%） | 用語 |
| 8 | コンテキストを閉じたとき、会話を止めるか | A 止める。ターンの途中なら断る（60%）／B 止めずに窓だけ片付ける（35%） | 体験の流れ |
| 9 | ほかのコンテキストを読み書きさせるか | A まずは自分のコンテキストだけ（75%）／B 読むのは許す（25%） | MCP の命令 |

3 の B を選ぶと、タスクと PR の担当の付け替えが毎回要る。A を既定にしても、B は `as: 'new'` として残せる。

## 実装の順番

1. 確かめ。Agent SDK のストリームからコンテキストウィンドウの使用量を読めるか。`/clear` の直後に列へ載せた発言が、新しい session id の最初の発言になるか（`pnpm session-check` に項目を足し、人間が走らせる）。
2. 縦に通す 1 本。会話を始めると会話 1 つのコンテキストができ、会話が `durun-os context open` で本文を渡すと、葉が会話の隣に開き、アプリ「コンテキスト」の「資料」に載り、サーバーを起こし直しても残るまで。通るもの: sdk の型（`Context`、`ContextRef`、`Intent` の `context`）、表、資源 `contexts` と `context/<id>`、命令 `show` と `open`、`apps/context` の最小、資料を出す葉。
3. 並べて作れるもの。2 で口が決まった後は、次の単位で別々に任せられる。

| 単位 | 中身 | 触る場所 | 先に要るもの |
|---|---|---|---|
| ア タスク | 表、`set-tasks`・`claim-task`、画面の欄 | `server`、`apps/context` | 2 |
| イ メモ | 表、`note`、画面の欄、最初の発言に書かせる指示 | `server`、`apps/context` | 2 |
| ウ 外の参照 | `link`、担当、断る理由、画面の欄 | `server`、`apps/context` | 2 |
| エ 会話を足す | `start`、`tell`、要約の組み立て、worktree の既定 | `server`、`claude-link` | 2 |
| オ 引き継ぎ | `handover`、引き継ぎ書、最初の発言、記録、履歴の区切り | `server`、`apps/session-chat` | イ、エ（要約の組み立て） |
| カ 残量 | 使用量を会話の値に出す、しきい値の知らせ | `claude-link`、`server` | 1 |
| キ 閉じる・開き直す | 葉を外して配置をしまう、戻す | `hosts/electron`、`system` | 2 |
| ク 履歴を読む | `history` | `server` | 2 |
| ケ タスクバー | 同じコンテキストのボタンを寄せる、まとめて前に出す | `shell` | 2 |

### dashboard-parity との対応

`dashboard-parity.md` は main にまだ無く、作業中の worktree にあるものを読んだ。「セッション」の節の項目を、コンテキストで置き換わるもの、コンテキストの上に載るもの、会話だけで済むものに分ける。

| 項目 | 分け方 | コンテキストでの形 |
|---|---|---|
| 一覧をテーマで束ね、PR・CI・JIRA・タスクの進み具合を出す | 置き換わる | 束ねるのはデスクトップ。進み具合はアプリ「コンテキスト」と `ContextSummary` |
| テーマ、ピン留め、並べ替え、題名の変更 | 一部が置き換わる | テーマは作らない。残りは会話の `labels` |
| アーカイブ、破棄、ゴミ箱 | 上に載る | コンテキストを閉じる。会話ごとの破棄は会話の側 |
| 子セッション（start・send・list・archive） | 置き換わる | `context start`・`tell`・`show`。始めた送り手を `ContextMember.startedBy` に持つ |
| 親を作り直し、子とタスクを付け替える | 置き換わる | 引き継ぎ。既定の形では付け替えが無い |
| 同じチケットを見ているセッションと PR の担当 | 置き換わる | 外の参照と担当。別のコンテキストが同じ参照を持つ場合の知らせは残る |
| セッションのバッジ（PR・JIRA・リンク・Slack） | 置き換わる | 外の参照から描く |
| 状態のタイムライン | 上に載る | 引き継ぎの記録が区切りになる |
| 作業中・回答待ちの件数 | 上に載る | コンテキストごとに数える |
| 概要、返答の候補、題名の候補 | 上に載る | 概要の材料に、目的と決めたことを使える |
| 使用制限が明けたら続けさせる、自動継続 | 会話だけ | 引き継ぎとは別。上限はアカウントの話 |
| 新しいセッションの選択、送信欄、待たせている送信、rewind、自動休止、CPU の優先度、サブエージェントの一覧、スキルの一覧、claude.ai/code で開く、ブックマーク | 会話だけ | — |

ほかの節では、「資料（present）」と「タスク」がコンテキストで置き換わる（`open`、`set-tasks`、`rename`）。「レビューと PR」の「担当 PR に付いたレビューを担当セッションへ知らせる」は、外の参照の担当の上に載る。

最初に作る「セッション」の節のうち、会話だけで済む項目は、コンテキストを待たずに進められる。置き換わる項目は、縦に通す 1 本の後に作る。

## 出典

- Eclipse Mylyn: https://help.eclipse.org/latest/topic/org.eclipse.mylyn.help.ui/Mylyn/FAQ/Task-Focused-UI.html
- JetBrains: https://www.jetbrains.com/help/idea/managing-tasks-and-context.html
- VS Code: https://code.visualstudio.com/docs/editing/workspaces/workspaces 、https://code.visualstudio.com/docs/configure/profiles
- macOS のステージマネージャ: https://support.apple.com/guide/mac-help/use-stage-manager-mchl534ba392/mac
- Claude Code: https://code.claude.com/docs/en/sub-agents 、https://code.claude.com/docs/en/agent-teams 、https://code.claude.com/docs/en/how-claude-code-works 、https://code.claude.com/docs/en/agent-sdk/sessions
- OpenAI: https://github.com/openai/swarm 、https://openai.github.io/openai-agents-python/handoffs/
- LangGraph: https://docs.langchain.com/oss/python/langgraph/persistence 、https://docs.langchain.com/oss/python/langgraph/graph-api
- CrewAI: https://docs.crewai.com/en/concepts/memory
- Anthropic: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents 、https://www.anthropic.com/engineering/multi-agent-research-system
- durun-dashboard: `server/handover.ts`、`server/workflow.ts`、`server/store.ts`、`server/agentTasks.ts`、`server/prOwner.ts`、`server/ticketSessions.ts`、`server/snapshot.ts`
