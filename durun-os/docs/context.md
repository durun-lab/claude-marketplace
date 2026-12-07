# コンテキストの設計

1 つの仕事に属する会話・資料・タスク・メモ・外の参照を束ねる「コンテキスト」の設計。「実装の順番」の 1（縦に通す 1 本）まで実装した。人間が決めたことは末尾の節にまとめた。

用語は `glossary.md` に従い、利用者に見える単位を「会話」、Claude Code のプロセスや session id を「セッション」と書く。Claude の「コンテキストウィンドウ」は省かずにそう書き、「コンテキスト」だけではこの文書の束を指す（「用語」の節）。

## 中心の判断

| 点 | 決めたこと |
|---|---|
| 持ち主 | サーバーが権威を持つ。会話の表と同じ SQLite に置き、資源 `contexts` と `context/<id>` として rev つきで配る |
| 属するもの | 会話、資料、外の参照（PR・JIRA など）、タスク、メモと決めたこと、引き継ぎの記録 |
| 木との関係 | 葉が Intent の `context` でコンテキストを指す。コンテキストは木を参照しない。木の権威はメインのままにする |
| デスクトップとの関係 | 1 つのデスクトップに複数のコンテキストを置ける。コンテキストはデスクトップに属さない |
| 会話との関係 | 会話は必ず 1 つのコンテキストに属する。会話を単体で始めると、会話 1 つだけのコンテキストができる |
| 協調 | 同じコンテキストの会話は、資料・タスク・メモを共有する。履歴は共有しない |
| 引き継ぎ | 新しい会話を立てて渡す。前の会話は止め、コンテキストに残して読めるようにする |
| 閉じる | 窓だけを片付ける。会話は動かしたままにし、開き直すと窓が戻る |
| 画面 | アプリ「コンテキスト」を葉として置く。人間が会話の隣にタイルで並べる |

durun-dashboard では、資料・バッジ・PR の担当・タスクがセッションに付いていた。そのため引き継ぎのたびに付け替えが要り、付け替えていないもの（資料、バッジ、PR の担当）が残った。束ねる先をコンテキストにすると、資料・タスク・メモはコンテキストに残り、引き継ぎで付け替えるのは会話の列と担当だけになる。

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
| Claude Code のサブエージェント | 親の会話の履歴を持たずに始まり、親に返るのは最後の報告だけ。ファイルのぶつかりは worktree で分ける | 会話どうしは履歴を共有しない。渡すのは書いた文だけ | — |
| Claude Code の agent teams（実験的） | 共有のタスクリスト（3 つの状態と依存）とメールボックスを持つ。タスクの取り合いはファイルロックで防ぐ。同じファイルを 2 つが書くと上書きになるので、ファイルの持ち主を分けるよう書かれている。リードは交代できない | タスクを 1 枚にして共有する。取る操作を排他にする。状態は 3 つ | リードを固定すること。各プロセスが JSON のファイルを直に書くこと（サーバーを通す） |
| Claude Code の compact と Agent SDK のセッション | compact は要約を残すが、序盤の細かい指示は失われうる。セッションが保つのは会話で、ファイルではない。結果を新しいセッションのプロンプトに渡すほうが堅いことが多い、と書かれている | 長く効かせる決まりは会話の外に置く。引き継ぎは新しい会話への最初の発言で渡す | 何が残るかを握れない要約に頼ること |
| OpenAI Swarm と Agents SDK の handoff | 既定では会話の履歴の全部が次のエージェントに渡る。`input_filter` で絞れる。`context` はアプリの側の状態で、履歴とは別 | 渡す中身を絞る口を持つ。アプリの側の状態と会話の履歴を分ける | 履歴を丸ごと渡すこと（コンテキストウィンドウが空かない） |
| LangGraph | checkpointer はスレッドごとの状態を保存する。Store はスレッドをまたぐ値を持つ。状態のキーごとに、同時の更新の合流の決まり（reducer）を持つ | 会話ごとの状態と、会話をまたぐ状態を分ける。項目の種類ごとに合流の決まりを決める（メモは追記、タスクは id ごとの更新） | 未確認: 合流の決まりが無いキーに並列で書いたときの動き |
| CrewAI の Memory | 保存のときに LLM が領域・分類・重要度を決め、似た記録があれば残すか書き換えるかも LLM が決める。領域は木で分ける | 領域をコンテキストごとに分ける | 分類と統合を LLM に任せる保存。何が残るかを握れない |
| Anthropic の記事 2 本 | 長い仕事では、エージェントがコンテキストウィンドウの外にメモを書き続ける。上限に近づいたら、きれいな文脈の新しいエージェントに引き継ぐ。成果物は外に書き、軽い参照だけを返す | メモと決めたことを、ふだんからコンテキストに書かせる。引き継ぎで渡すのは題名と読み方で、中身は読ませる | — |

### durun-dashboard

| もの | いまの作り | 採るもの | 避けるもの |
|---|---|---|---|
| 引き継ぎ（`server/handover.ts`、`workflow.ts` の `renewWorkflowSession`） | 人間の操作でだけ始まる。新しいセッションを起動し、子のセッションの親とタスクを付け替え、前のセッションを片付ける。要約は渡さない | 新しいセッションを立て、子とタスクを次へ渡す | 資料・バッジ・PR の担当が前のセッションに残ること。要約なしで白紙から始めること |
| 複製へ写す（`store.ts` の `moveSession`） | `--resume` が別の id を作ったとき、設定を丸ごと写す | 設定（題名、モデルなど）を次へ写す | 後から追って写すこと。付け替えは新しい会話を起動する前に済ませる |
| タスク（`server/agentTasks.ts`） | セッションごとの木。状態は 3 つ。親・待ち合い・チケット・任せた先を持つ | 木と 3 つの状態、チケットとの結び付き | セッションごとに持つこと。任せるたびに手順を子へ移す処理が要る |
| PR の担当（`server/prOwner.ts`、`ticketSessions.ts`） | 担当は、人間の上書き、PR を作ったセッション、タスクにしたセッションの順で決まる。担当がほかにいる PR のタスクは進行中にできず、担当へ回すよう返す。レビューは担当へ届く | 担当を 1 つに決める順と、担当でない会話を断る理由を返す作り | 表を持たず、毎回バッジを突き合わせて計算すること |
| 資料（`present`）とバッジ | 資料はセッションの id に 1 つずつ結ぶ。バッジはタスク・人間の指定・発言に出た URL・ブランチから毎回作る | 資料とバッジの材料 | セッションに結ぶこと |
| テーマ | セッションに付く文字列。資料やタスクを束ねる実体ではない | — | durun-os ではデスクトップが代わりになる |
| コンテキストウィンドウの残量 | 表示にだけ使う。引き継ぎのきっかけにはしていない | 残量の測り方 | — |

## コンテキストの定義

### 属するもの

| もの | 中身 | 合流の決まり |
|---|---|---|
| 会話 | 会話の id、役割の名前、始めた送り手、加わった時刻。引き継いだ前の会話も列に残す | id ごとの更新 |
| 資料 | 開き直す Intent と題名。present で渡した本文は、データディレクトリにファイルとして置く | id ごとの更新 |
| 外の参照 | PR・JIRA・URL。Intent と題名に加えて、担当の会話を 1 つ持てる | id ごとの更新。担当は空のときだけ取れる |
| タスク | 題名、状態（3 つ）、親、待っているタスク、結び付く参照、担当の会話 | id ごとの更新。担当は空のときだけ取れる |
| メモと決めたこと | 本文、種類（メモ・決めたこと）、書いた送り手、時刻 | 追記だけ |
| 引き継ぎの記録 | どの会話から、どの会話へ、いつ、誰が始めたか。引き継ぎ書の本文 | 追記だけ |

資料と外の参照は、どちらも「Intent で開けるもの」なので 1 つの列（`refs`）に持ち、種類で分ける。durun-dashboard のバッジは、この列から描く。資料の持ち主はコンテキストで、足した会話ではない。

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

葉がコンテキストを指すだけにする。1 つのデスクトップに複数のコンテキストを置け、葉を別のデスクトップへ動かすのも止めない。新しいコンテキストは今のデスクトップに開く。デスクトップごとのコンテキストの一覧は、そのデスクトップにある葉から計算する。

- テーマは作らず、デスクトップが代わりになる。durun-dashboard では 1 つのテーマに複数の PR や課題の仕事が並んでいたので、1 つのデスクトップに複数のコンテキストが並ぶ。
- 木の権威はメイン、コンテキストの権威はサーバーにある。互いを参照し合うと、片方が起き直したときに食い違う。そのため参照は葉からコンテキストへの片方向にする。
- 退けた案は、デスクトップとコンテキストを 1 対 1 にする形（VS Code の窓とワークスペース）。同じテーマの 2 つの PR を並べて見られない。

### 会話とコンテキストの数

会話は必ず 1 つのコンテキストに属する。単体で始めた会話には、会話 1 つだけのコンテキストを作る。資料とタスクの付け先が常にあり、「会話に付けるか、コンテキストに付けるか」の分かれ道ができない。単体の会話の体験が、そのままコンテキストの最小の形になる。見るだけの会話には作らず、引き取ったときに作る。

## 体験の流れ

```mermaid
sequenceDiagram
  actor H as 人間
  participant M as 画面とメイン
  participant S as サーバー
  participant A as 会話 1
  participant B as 会話 2
  participant C as 会話 1 の次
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
  Note over M: 会話 1 の残量が減ってきたのを人間が見る
  H->>M: 引き継ぐ
  S->>A: 引き継ぎ書を書かせる
  A->>S: durun-os context handover（引き継ぎ書）
  S->>A: 止める
  Note over S: 会話の列と担当を付け替える
  S->>C: 起動し、最初の発言を送る
  Note over M: 会話 1 の葉を、会話 1 の次に替える
  H->>M: 閉じる
  Note over M: 葉を外し、配置をしまう
  Note over B,C: 会話は動いたまま
  H->>M: 開き直す
  Note over M: 配置を戻す
```

- 資料を開く命令は、durun-dashboard の `present` に当たる。サーバーが資料の列に足してから Intent を出すので、人間が葉を閉じても資料は残り、アプリ「コンテキスト」から開き直せる。
- 人間が手で開いた葉は、葉のメニューからコンテキストに入れる。

### 閉じると開き直す

閉じるのは窓だけで、会話は動かしたままにする。Mylyn は無効にするとエディタを閉じるが、durun-os の会話は裏で仕事を続けるので、止めない点が違う。

| とき | 動き |
|---|---|
| 閉じる | メインが、そのコンテキストの葉を木から外し、配置（部分木と置き場所、デスクトップ）をしまう。サーバーはコンテキストの状態を `closed` にする。会話のプロセスには触れない |
| 閉じている間 | 会話は動き続ける。確認待ちと、作業を終えた知らせは通知で出る。会話が `durun-os context open` を呼ぶと、資料の列には足すが、葉は開かない |
| 開き直す | メインが、しまった配置を元のデスクトップに戻す（デスクトップが無くなっていれば今のデスクトップ）。葉は Intent から開き直り、会話の葉は今の履歴を読み込む。閉じている間に引き継いだ会話の葉は、次の会話に替える。閉じている間に増えた資料は、アプリ「コンテキスト」の「資料」に出るだけで、葉は開かない |
| 通知から開く | 閉じているコンテキストの会話を通知から開くと、コンテキストを開き直す |

しまった配置が無いとき（壊れて読めないときなど）は、動いている会話とアプリ「コンテキスト」を並べて開く。

## 引き継ぎ

コンテキストウィンドウを使い果たした会話を止め、新しい会話を立てて同じ仕事を続けさせる。

同じ会話の中で `/clear` して渡す形は持たない。引き継ぎの道が 2 通りあると、付け替えの有無で状態が 2 つに分かれるためである（session-sdk.md の「届け方を 1 通りにする」と同じ判断）。同じ会話のままコンテキストウィンドウを空けたいときは、今ある compact と clear を使う。

### 渡すもの

資料・タスク・メモはコンテキストに付いているので、新しい会話は付け替えなしで読める。サーバーが最初の発言を組み立てて渡すのは、次の読み方だけにする。

| 渡すもの | 最初の発言に載せる形 |
|---|---|
| コンテキストの名前と目的 | 本文 |
| 引き継ぎ書（前の会話が書いた、いまの状況と次の一手） | 本文 |
| 決めたこと | 本文。多ければ新しい順に切り、残りは命令で読ませる |
| 自分が担当のタスクと外の参照 | 題名と状態 |
| 資料とほかの外の参照 | 題名と種類だけ。中身は開いて読ませる |
| 同じコンテキストのほかの会話 | 題名、役割、作業ディレクトリ |
| 前の会話の履歴 | 載せない。`durun-os context history` で読めると書く |

引き継ぎ書を書けないとき（コンテキストウィンドウが尽きて発言を受け付けない、プロセスが落ちた）は、引き継ぎ書なしで渡す。そのときも困らないよう、メモと決めたことをふだんからコンテキストに書かせる。書かせる指示は、会話の最初の発言に入れる。

### 始める人

入口は 1 つの操作（`handover`）にまとめ、始め方だけを分ける。

| 始め方 | 動き |
|---|---|
| 人間 | アプリ「コンテキスト」か会話の窓のメニューから始める |
| 会話自身 | 区切りのよいところで `durun-os context handover` を呼ぶ。引き継ぎ書を引数で渡す |

残量は表示だけに使う。引き継ぎのきっかけにも、知らせにも使わない。始めるのは人間か会話自身だけである。

残量は、読める手段があれば会話の値にコンテキストウィンドウの使用量として足し、無ければ出さない。測るためだけの起動や statusline の追加はしない（「環境に置くもの」）。

### 手順

1. 断る条件を見る。見るだけの会話、答えを待っている確認待ちがある会話、すでに引き継いだ会話は断り、理由を `can.handover` で配る。
2. ターンの途中なら終わるのを待つ。急ぐときは人間が割り込む。
3. 人間が始めたときは、会話に引き継ぎ書を書かせる発言を送り、`durun-os context handover` が呼ばれるのを待つ。期限を過ぎたら引き継ぎ書なしで進める。
4. 前の会話のプロセスを止め、止まり終えるのを待つ（session-sdk.md の `stopOwned`）。同じ作業ディレクトリに、同じ仕事の書き手が 2 つ並ぶ時間を作らない。
5. 新しい会話を会話の表に作り、下の付け替えと引き継ぎの記録を 1 回の書き込みで確定させる。途中でサーバーが落ちても、付け替えが半分だけ済んだ状態を残さない。
6. 最初の発言を送信の列に載せ、新しい会話を起動する。
7. 前の会話を出していた葉は、同じ場所で新しい会話に替わる。葉が自分の会話の引き継ぎ先を見て、開き直す Intent を書き換える。休んでいた葉は、戻ったときに替える。引き継ぎの後に人間が前の会話を開いた葉は、替えない。

### 付け替えるもの

| もの | 付け替え |
|---|---|
| コンテキストの会話の列 | 新しい会話を足し、役割と「前の会話」を持たせる。前の会話は列から外さず、抜けた時刻と引き継ぎ先を付ける |
| タスクの担当 | 前の会話が担当のタスクを、新しい会話の担当にする |
| 外の参照の担当 | 同じく新しい会話に移す。PR に付いたレビューの届け先も一緒に移る |
| 前の会話が始めた会話 | 始めた送り手を新しい会話に書き換える。「担当が始めた会話は進めてよい」の判定を続けるため |
| 届けていない送信 | 前の会話の列で待っていた発言（`queued`・`held`）を、新しい会話の列へ移す。この後に前の会話へ `tell` された発言も、引き継ぎ先へ回す |
| 会話の設定 | 題名、`labels`、作業ディレクトリ、モデル、権限モード、アカウントを写す（fork と同じ）。`origin` に前の会話と `kind: 'handover'` を書く |
| 資料 | 付け替えない。持ち主はコンテキストで、開いている資料の葉もそのまま残る。足した送り手（`addedBy`）は記録なので、前の会話のまま残す |
| メモと決めたこと | 付け替えない。書いた送り手も前の会話のまま残す |
| 会話ログと履歴 | 写さない。新しい会話は空のコンテキストウィンドウで始まる |

### 前の会話

- 止めて、コンテキストの会話の列に残す。アプリ「コンテキスト」の「会話」に、引き継ぎ済みとして出す。
- 人間は開いて履歴を読める。新しい会話とほかの会話は `durun-os context history` で読める。
- 発言は断る（`can.send` の理由に「引き継ぎ済み」と引き継ぎ先を返す）。再開させると、同じ仕事を持つ会話が 2 つになるためである。前の会話の続きを別に試したいときは fork する。
- 片付ける（一覧から外す、破棄する）のは、会話の側の操作で人間がする。引き継ぎでは消さない。

### compact・clear・fork との違い

| 操作 | 会話 | 次に渡るもの | 使いどころ |
|---|---|---|---|
| compact | 同じ会話。session id も変わらない | Claude Code が作る要約。中身は握れない | 同じ話を続ける |
| clear | 同じ会話。session id が変わる | 何も渡らない | 話を変える |
| fork | 新しい会話。元も動かせる | 履歴の全部。コンテキストウィンドウは空かない | 途中から別の案を試す |
| 引き継ぎ | 新しい会話。前の会話は止める | サーバーが組み立てた最初の発言と、付け替えた担当 | 同じ仕事を、空いたコンテキストウィンドウで続ける |

fork と引き継ぎは、どちらも新しい会話を作り `origin` で元を指す。違いは、fork が履歴を写して元を残すのに対し、引き継ぎは履歴を写さず、担当を移して元を止めることにある。segments は会話の中の session id の列のままで、引き継ぎでは増えない。会話をまたぐつながりは、コンテキストの引き継ぎの記録が持つ。

## 協調

### 共有するもの

| もの | 共有の仕方 |
|---|---|
| 資料・外の参照・タスク・メモ | 同じコンテキストの会話は、どれも読み書きできる。書いた送り手を残す |
| 変わったことの知らせ | イベント `context.changed` と資源の差分。会話へは勝手に発言として流さない。会話は `durun-os context show` で読み直す |
| 会話どうしの発言 | `durun-os context tell` が相手の送信の列に入れる。送り手は `agent` と会話の id |
| 履歴 | 共有しない。読みたいときは `durun-os context history` で相手の履歴を読む |

2 つ目の会話を足すときは、サーバーが最初の発言にコンテキストの要約を載せる。引き継ぎで渡すものと同じ組み立てを使う。

ほかのコンテキストは、読むことだけを許す。`list` で一覧を、`show` と `history` にコンテキストの id を渡して中身を読める。書く操作（資料・タスク・メモ・担当・`tell`・`start`・`handover`）は、自分のコンテキストにだけ効く。

### 書き込みのぶつかり

| ぶつかる場所 | 扱い | 先例 |
|---|---|---|
| コンテキストの中身 | サーバーが 1 つの口で順に当てる。タスクと参照の担当は、空のときだけ取れる | agent teams のタスクの取り合い |
| 同じ PR・同じブランチ | 外の参照に担当の会話を 1 つ決める。担当でない会話がその参照のタスクを進行中にしようとしたら断り、担当へ `tell` するよう理由を返す。担当が始めた会話は進めてよい | durun-dashboard の `ownerOf`・`ownedElsewhere`・`actsFor` |
| 同じファイル（同じ作業ディレクトリ） | 知らせるだけにする。同じ作業ディレクトリで動く会話が 2 つになったら、アプリ「コンテキスト」の「会話」に印を出し、足した会話の最初の発言にも相手の会話を書く。worktree で分けるかは、始める人が作業ディレクトリで選ぶ | agent teams の注意書き（ファイルの持ち主を分ける） |
| 同じ会話ログ | コンテキストでは扱わない。書き手を会話ごとに 1 つにする今の決まりのまま | session-sdk.md の「書き手」 |

### 「セッションの交通整理」との関係

design.md の「セッションの交通整理」は、1 つの会話への送信の順番（FIFO、送り手の印、人間の優先）を決めている。コンテキストはその 1 つ上で、会話と会話のあいだの担当を決める。会話どうしの発言は新しい道を作らず、同じ送信の列を通す。

担当の印で足りなくなったら、design.md と同じく期限付きの貸し出し（Lease）に進める。止まった会話が担当を持ったままになる問題が先に出るはずで、そのときは期限と、古い担当の書き込みを弾く番号を足す。

## 画面

情報を束ねて見せる場所は、アプリ「コンテキスト」にする。葉として置き、会話の隣にタイルで並べるのは人間が決める。durun-os では情報の置き場所は葉で、並べ方は人間が木で決めるためである。会話の窓の脇に欄を出す形は退けた。会話が 2 つあると同じ欄が 2 つ出て、会話のアプリがほかの資源を描くことになる。

これに、次の 2 つを小さく足す。

- 会話の窓の見出しに、コンテキストの名前を出す（枠に渡す値を 1 つ足すだけ）。
- タスクバーで、同じコンテキストの窓のボタンを隣に寄せる。押すと、そのコンテキストの窓がまとめて前に出る（XP のタスクバーのグループ化、ステージマネージャの組）。これは後回しにできる。

アプリ「コンテキスト」の項目名は名詞だけにする。

| 欄 | 出すもの |
|---|---|
| 会話 | 題名、状態、役割、残量。同じ作業ディレクトリの印。引き継ぎ済みの会話は下に分ける |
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

/** 資源 contexts の 1 行。一覧とタスクバーに使う。closed は窓を片付けただけで、会話は動いている。 */
export type ContextSummary = {
  id: ContextId; name: string; state: 'open' | 'closed';
  /** 引き継ぎ済みの会話は含めない。 */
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

export type ContextMember = {
  conversation: ConversationId; role?: string; startedBy: Sender; joinedAt: number;
  /** 引き継ぎでつながる前と次の会話。次がある会話は止まっていて、leftAt を持つ。 */
  replaces?: ConversationId; replacedBy?: ConversationId; leftAt?: number;
};
/** 資料（doc）と外の参照（link）。どちらも Intent で開く。持ち主はコンテキスト。 */
export type ContextRef = {
  id: ContextRefId; kind: 'doc' | 'link'; intent: Intent; title: string;
  /** 外の参照の担当。空のときだけ取れる。引き継ぎで次の会話に移る。 */
  owner?: ConversationId;
  addedBy: Sender; addedAt: number;
};
export type ContextTask = {
  id: ContextTaskId; title: string; state: 'pending' | 'in_progress' | 'completed';
  parent?: ContextTaskId; blockedBy?: ContextTaskId[]; ref?: ContextRefId;
  assignee?: ConversationId;
};
export type ContextNote = { id: string; kind: 'note' | 'decision'; text: string; by: Sender; at: number };
export type Handover = { id: string; from: ConversationId; to: ConversationId; note?: string; startedBy: Sender; at: number };

/** capability contexts。読むだけ。ほかのコンテキストも読める。 */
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
  /** 状態だけを変える。会話は止めない。窓を片付けて戻すのはメイン。 */
  close: (id: ContextId) => Promise<void>;
  reopen: (id: ContextId) => Promise<void>;
  /** コンテキストの中で会話を始める。最初の発言に要約が載る。 */
  start: (id: ContextId, opts: StartOptions & { role?: string }) => Promise<Conversation>;
  move: (conversation: ConversationId, to: ContextId) => Promise<void>;
  addRef: (id: ContextId, ref: { kind: 'doc' | 'link'; intent: Intent; title: string }) => Promise<ContextRef>;
  removeRef: (id: ContextId, ref: ContextRefId) => Promise<void>;
  setOwner: (id: ContextId, ref: ContextRefId, owner: ConversationId | undefined) => Promise<void>;
  setTasks: (id: ContextId, tasks: Partial<ContextTask>[]) => Promise<ContextTask[]>;
  note: (id: ContextId, note: { kind: 'note' | 'decision'; text: string }) => Promise<void>;
  /** 新しい会話を立てて渡し、前の会話を止める。戻り値の to が次の会話。 */
  handover: (conversation: ConversationId, opts?: { note?: string }) => Promise<Handover>;
};
```

既にある型へ足すもの。

| 型 | 足すもの |
|---|---|
| `Intent` | `context?: ContextId`。葉がどのコンテキストのものかを示す。`open` に渡すと、同じコンテキストの葉の隣に開く |
| `Conversation` | `context: ContextId` と、コンテキストウィンドウの使用量 `contextWindow?: { used: number; size: number }` |
| `Conversation` の `origin.kind` | `handover`。次の会話が、前の会話と最後の項目を指す |
| `Op`（`Can` のキー） | `handover`。断る理由（ターンの途中、確認待ち、見るだけの会話、引き継ぎ済み）を値で配る。引き継ぎ済みの会話は `send` と `resume` も理由つきで断る |
| `Capability` | `contexts`、`contexts.control` |

### 資源とイベント

| 資源 | 全量 | 差分 |
|---|---|---|
| `contexts` | `ContextSummary[]` | `{upsert, remove}` |
| `context/<id>` | `Context` | 列ごとの `{upsert, remove}`（メモと引き継ぎの記録は `append`） |

どちらも今の資源と同じく rev を持ち、版が飛んだら全量を取り直す。変わるとイベント `context.changed` を流す。引き継ぎと、会話が属するコンテキストの替わりは、`conversations` の差分にも出る。

### MCP の命令

範囲は `context`。アプリ「コンテキスト」の id と同じ名前にして、範囲の決まり（アプリの id か `os`）を守る。答えるのはサーバーで、葉が起きていなくても、コンテキストが閉じていても呼べる（`browser` の命令をメインが答えるのと同じ扱い）。

| 操作 | すること | ほかのコンテキスト | durun-dashboard で当たるもの |
|---|---|---|---|
| `list` | コンテキストの一覧を読む | 読める | — |
| `show` | 要約を読む（名前、目的、会話、タスク、資料の題名、決めたこと） | 読める | `list_sessions`・`list_tasks`・`ticket_sessions` |
| `history` | 会話の履歴を読む。引き継いだ前の会話も読める | 読める | — |
| `open` | 資料を足して葉を開く。本文かファイルか URL を渡す | 断る | `present` |
| `link` | 外の参照を足す。担当を取る | 断る | `set_task` の jira、バッジ |
| `set-tasks` | タスクを足す・変える | 断る | `create_tasks`・`update_tasks` |
| `claim-task` | 担当が空のタスクを取る | 断る | — |
| `note` | メモか決めたことを書く | 断る | — |
| `tell` | 会話へ発言を送る | 断る | `send_to_session` |
| `start` | 会話を足す | 断る | `start_session` |
| `handover` | 自分の引き継ぎを始める。引き継ぎ書を渡す | — | — |
| `rename` | 名前と目的を変える | 断る | `set_task` の theme と title |

呼び手の会話は MCP の URL に入れた会話の id で決め、書く操作はその会話のコンテキストにだけ通す。つなぐのは durun-os が起動して持つセッションだけにした（「実装で決めたこと」）。

## 用語

「コンテキスト」は Claude の「コンテキストウィンドウ」と紛れる。文書・コード・画面で次のように書き分ける。画面でも束を「コンテキスト」と呼び、残量の項目名には「コンテキスト」を入れない。

| 指すもの | 文書と画面 | 識別子 |
|---|---|---|
| この文書の束 | コンテキスト | `Context`、`ContextId`、資源 `contexts` |
| Claude が一度に読める量 | コンテキストウィンドウ（省かない。画面には出さない） | `contextWindow` |
| その残り | 残量 | `contextWindow.size` から `contextWindow.used` を引いた値 |

「コンテキスト」と「残量」は用語集（`glossary.md`）に足した。次の行は、実装のときに足す。

| 用語 | 識別子 | 意味 |
|---|---|---|
| 資料 | `ContextRef`（`kind: 'doc'`） | コンテキストに属する、Intent で開けるもの。葉を閉じても残る |
| 外の参照 | `ContextRef`（`kind: 'link'`） | PR・JIRA・URL。担当の会話を 1 つ持てる |
| 引き継ぎ | `handover`、`Handover` | コンテキストウィンドウを使い果たした会話を止め、新しい会話を立てて同じ仕事を続けさせること。「引き取り」（`adopt`）とは別 |

「引き継ぎ」と「引き取り」は字が近い。紛れるなら、画面の操作名を「引き継ぐ」から別の言い方に替える。

## 人間が決めたこと

| 番号 | 点 | 決めたこと | 節 |
|---|---|---|---|
| 1 | デスクトップとの関係 | 葉がコンテキストを指すだけにする。1 つのデスクトップに複数置ける | デスクトップとの関係 |
| 2 | 会話とコンテキスト | 会話は必ず 1 つのコンテキストに属する | 会話とコンテキストの数 |
| 3 | 引き継ぎの形 | 新しい会話を立てて渡す | 引き継ぎ |
| 4 | 残量 | 表示だけ。知らせも制御もしない。読めなければ出さない | 始める人 |
| 5 | 同じ作業ディレクトリに書く 2 つ目の会話 | 知らせるだけ。worktree を既定にしない | 書き込みのぶつかり |
| 6 | 情報を束ねて見せる場所 | アプリ「コンテキスト」を葉として置く | 画面 |
| 7 | 画面の呼び名 | 束は「コンテキスト」、残量は「残量」 | 用語 |
| 8 | コンテキストを閉じたとき | 窓だけを片付け、会話は動かしたままにする | 閉じると開き直す |
| 9 | ほかのコンテキスト | 読むのは許す。書くのは自分のコンテキストだけ | 共有するもの |

3 に合わせて設計で決めたこと: 同じ会話の中で `/clear` して渡す形は持たず、引き継ぎの道を 1 つにする。前の会話は止めてコンテキストに残し、発言は断る。


## 実装の順番

1. 縦に通す 1 本。会話を始めると会話 1 つのコンテキストができ、会話が `durun-os context open` で本文を渡すと、葉が会話の隣に開き、アプリ「コンテキスト」の「資料」に載り、サーバーを起こし直しても残るまで。通るもの: sdk の型（`Context`、`ContextRef`、`Intent` の `context`）、表、資源 `contexts` と `context/<id>`、命令 `show` と `open`、`apps/context` の最小、資料を出す葉。
2. 並べて作れるもの。1 で口が決まった後は、次の単位で別々に任せられる。

### 実装で決めたこと（1 縦に通す 1 本）

人間の追加の決定: 会話をサーバーにつなぐのは、durun-os が起動して持つセッションだけにする。外の端末のセッションをつなぐ方法は作らない。

| 点 | 決めたこと | 倣ったもの |
|---|---|---|
| 会話をつなぐ方法 | 持つセッションの起動に、SDK の `mcpServers` で `http://127.0.0.1:<ポート>/mcp/<会話の id>` を渡す。サーバーは URL の会話の id を会話の表と照らして呼び手を決める（`Caller.conversation`）。URL に id の無い `/mcp` は今までどおり PID で決め、ペインの貸し先にだけ使う | session-sdk.md の「子プロセスに会話の id を持たせる」 |
| durun-os のツールの確認 | 持つセッションには `allowedTools` で `mcp__durun-os__durun-os` を渡し、確認なしで使わせる。OS 自身のツールで、取り返しのつかないアプリのコマンドは `confirm` で別に断るため | — |
| 表 | `contexts`・`context_members`・`context_refs` を会話の表と同じ `conversations.db` に置く。`context_members` の主キーを会話の id にし、会話が 2 つのコンテキストに属せないようにする | — |
| 会話を作るときの付け方 | 始めた会話と引き取った会話は、会話 1 つだけのコンテキストを作る。名前は会話の題名。fork と切り出しの rewind は元と同じコンテキストに入れる（同じ仕事の別の案のため） | — |
| 既存の会話の移し替え | 起動のたびに、どのコンテキストにも属さない会話（コンテキストより前の会話、加える前に落ちた会話）へ、会話 1 つだけのコンテキストを作る。2 回目の起動では作り直さない | — |
| 資料の本文 | `<データディレクトリ>/contexts/<コンテキストの id>/<資料の id>.md` に置き、書いてから列に足す。表には題名と Intent だけを持つ | — |
| 資料の Intent | `{ type: 'doc', target: 資料の id, context }`（`DocIntent`）。開くのはアプリ「資料」（id は `doc`）。本文は Markdown のまま折り返して出す | — |
| Intent で開くアプリ | Intent の `type` をアプリの id として開く（メニューの開き方と同じ）。アプリが別の type を受ける宣言（design.md の `handles`）は、要るときに足す | Android の Intent（解決は後回し） |
| 葉の置き場所 | 木のアクション `openIntent` が決める。近くに置く葉（`near`）があればその右、無ければ同じコンテキストの葉の右。同じコンテキストの葉は、Intent を出した会話（`by`）を出す葉を先にし、手前の葉、今のデスクトップと外の窓の葉の順で探す。見えないデスクトップには開かず、無ければ今のデスクトップに浮かせる | — |
| 会話の葉のコンテキスト | アプリ「セッション」が、選んだ会話の `context` を葉の Intent に書く。target は会話の id のまま | — |
| アプリから葉を開く口 | capability `open`（`ctx.host.open(intent)`）。この葉を `near` にして開く | design.md の capability `open` |
| capability | `contexts` は読むだけ（一覧、中身、差分、資料の本文）。書く口（`contexts.control`）は、画面から書く単位で足す | — |
| 型の範囲 | `Context` は会話（`members`）と資料（`refs`）だけを持つ。タスク・メモ・外の参照・引き継ぎの記録は、それぞれの単位で型と列を足す。`ContextSummary` の進み具合も単位アで足す（設計の骨格の `tasks` は中身の `tasks` と名前がぶつかるので、別の名前にする） | — |
| 差分の形 | `contexts` は `{upsert, remove}`。`context/<id>` は `summary` を丸ごと置き換え、列（`members`・`refs`）は id ごとの `{upsert, remove}`。変わるたびにイベント `context.changed` を流す | — |
| 命令 | `show` は JSON で要約を返し、`context` を渡すとほかのコンテキストも読める。`open` は `title` と `body` を受け、呼び手の会話のコンテキストに資料を足してから葉を開かせる。ホストがいないなど葉を開けなくても、資料は残したまま成功で返す | — |
| アプリ「コンテキスト」 | id は `context`。上に選ぶ欄、下に「資料」の一覧。押すと資料の葉をこの葉の隣に開く。範囲 `context` の命令はサーバーが答えるので、アプリは `commands` を持たない | — |


| 単位 | 中身 | 触る場所 | 先に要るもの |
|---|---|---|---|
| ア タスク | 表、`set-tasks`・`claim-task`、画面の欄 | `server`、`apps/context` | 1 |
| イ メモ | 表、`note`、画面の欄、最初の発言に書かせる指示 | `server`、`apps/context` | 1 |
| ウ 外の参照 | `link`、担当、断る理由、画面の欄 | `server`、`apps/context` | 1 |
| エ 会話を足す | `start`、`tell`、要約の組み立て、同じ作業ディレクトリの印 | `server`、`apps/context` | 1 |
| オ 引き継ぎ | `handover`、引き継ぎ書、新しい会話と付け替え、前の会話の止め方と断る理由、最初の発言、葉の替わり | `server`、`apps/session-chat`、`apps/context` | ア、ウ、エ（付け替える相手と要約の組み立て） |
| カ 残量 | 読める手段があれば使用量を会話の値に出し、会話の欄に表示する | `claude-link`、`server`、`apps/context` | 1 |
| キ 閉じる・開き直す | 葉を外して配置をしまう、戻す、閉じている間の `open` の扱い | `hosts/electron`、`system`、`server` | 1 |
| ク 読む命令 | `list`、`history`、ほかのコンテキストの `show` | `server` | 1 |
| ケ タスクバー | 同じコンテキストのボタンを寄せる、まとめて前に出す | `shell` | 1 |

### dashboard-parity との対応

`dashboard-parity.md`（ブランチ `docs/durun-os-dashboard-parity`）の「セッション」の節の項目を、コンテキストで置き換わるもの、コンテキストの上に載るもの、会話だけで済むものに分ける。

| 項目 | 分け方 | コンテキストでの形 |
|---|---|---|
| 一覧をテーマで束ね、PR・CI・JIRA・タスクの進み具合を出す | 置き換わる | 束ねるのはデスクトップ。進み具合はアプリ「コンテキスト」と `ContextSummary` |
| テーマ、ピン留め、並べ替え、題名の変更 | 一部が置き換わる | テーマは作らない。残りは会話の `labels` |
| アーカイブ、破棄、ゴミ箱 | 上に載る | コンテキストを閉じるのは窓の片付けで、アーカイブとは別。引き継ぎ済みの会話を片付けるのに、会話のアーカイブを使う |
| 子セッション（start・send・list・archive） | 置き換わる | `context start`・`tell`・`show`。始めた送り手を `ContextMember.startedBy` に持つ |
| 親を作り直し、子とタスクを付け替える | 置き換わる | 引き継ぎ。付け替えるのは会話の列と担当で、資料とメモはコンテキストに残る |
| 同じチケットを見ているセッションと PR の担当 | 置き換わる | 外の参照と担当。ほかのコンテキストが同じ参照を持つかは `list` と `show` で読める |
| セッションのバッジ（PR・JIRA・リンク・Slack） | 置き換わる | 外の参照から描く |
| 状態のタイムライン | 上に載る | 引き継ぎの記録が、会話をまたぐ区切りになる |
| 作業中・回答待ちの件数 | 上に載る | コンテキストごとに数える。閉じたコンテキストの分も数える |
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
