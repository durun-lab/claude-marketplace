import type { ComponentChildren } from 'preact';
import { SessionTimeline, TIMELINE_TITLE } from './SessionTimeline.tsx';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { type Attention, type ChatEntry, type DocMeta, type OutboxMessage, type Session, type Snapshot, bookmarkKey } from '../shared/types.ts';
import { api, attempt } from './api.ts';
import { BOOKMARKS_ICON, BOOKMARKS_KEY, BOOKMARKS_TITLE, BookmarksIcon, openBookmarks } from './Bookmarks.tsx';
import { CodeView } from './CodeView.tsx';
import { Dashboard, type EditProps, type Widget, type WidgetFocus, WidgetPanel, showWidget } from './Dashboard.tsx';
import { saveSessionLayout, useDashboards } from './dashboards.ts';
import { unreadMessages } from './delivery.ts';
import { SessionDocs } from './Docs.tsx';
import { EXPLORER_ICON, EXPLORER_KEY, EXPLORER_TITLE, ExplorerIcon, openExplorer } from './Explorer.tsx';
import { Glossary } from './Glossary.tsx';
import { IE_ICON, IE_KEY, IE_TITLE, InternetExplorerIcon, openInternetExplorer } from './InternetExplorer.tsx';
import { NOTEPAD_ICON, NOTEPAD_KEY, NOTEPAD_TITLE, NotepadIcon, openNotepad } from './Notepad.tsx';
import { PROOFREAD_ICON, PROOFREAD_KEY, PROOFREAD_TITLE, ProofreadIcon, openProofread } from './Proofread.tsx';
import { RECYCLE_BIN_ICON, RECYCLE_BIN_KEY, RECYCLE_BIN_TITLE, RecycleBinIcon, openRecycleBin } from './RecycleBin.tsx';
import { LEARN_ICON, LEARN_KEY, LEARN_TITLE, LearnIcon, openLearn } from './Learn.tsx';
import { WORKFLOW_ICON, WORKFLOW_KEY, WORKFLOW_TITLE, WorkflowIcon, openWorkflow } from './Workflow.tsx';
import { TERMINAL_ICON, TERMINAL_KEY, TERMINAL_TITLE, TerminalIcon, openTerminal } from './Terminal.tsx';
import { FL_ICON, FL_KEY, FL_TITLE, FlConnectIcon, openFlConnect } from './FlConnect.tsx';
import { MM_ICON, MM_KEY, MM_TITLE, MovieMakerIcon, openMovieMaker } from './MovieMaker.tsx';
import { CDRIP_ICON, CDRIP_KEY, CDRIP_TITLE, CdRipIcon, openCdRip } from './CdRip.tsx';
import { TRANSLATE_ICON, TRANSLATE_KEY, TRANSLATE_TITLE, TranslateIcon, openTranslate } from './Translate.tsx';
import { type Control, type Float, FloatWindow, GITHUB_ICON, JIRA_ICON } from './Float.tsx';
import { NEW_SESSION_ICON, NEW_SESSION_TITLE, NewSessionIcon, openNewSession } from './Home.tsx';
import { pickInWidget, reloadSnapshot, useFetch, usePicked, useWaitCursor } from './hooks.ts';
import { COLS, ROWS, type Layout } from './layout.ts';
import { COMPLETION_ID, CompletionMenu, OutboxList, asksOf, useCompletion } from './Messaging.tsx';
import { AgentList, Chat, DIAGRAM_ICON, DiagramIcon, type Jump, REMOTE_ICON, REMOTE_TITLE, RemoteIcon, Summary, TaskList, launchDiagram, openRemote } from './Overview.tsx';
import { PR_REVIEW_TITLE, PrReview } from './PrReview.tsx';
import { JIRA_VIEW_TITLE, JIRA_WIDGET, JiraWidget } from './JiraView.tsx';
import { SLACK_THREAD_TITLE, SLACK_WIDGET, SessionSlack, slackThreadControls } from './SlackThread.tsx';
import { PR_TITLE, PR_WIDGET, PrWidget } from './PrView.tsx';
import { type SessionTab, currentSessionId, href } from './router.ts';
import { Chip, CopyButton, CopyText, Empty, IssueChip, JiraChips, Loading, PrChips, StatusBadge, StatusDot, ticketStatus } from './ui.tsx';
import { UsageView } from './Usage.tsx';

const ThemeEditor = ({ s, themes }: { s: Session; themes: string[] }) => {
  const [value, setValue] = useState(s.theme);
  useEffect(() => setValue(s.theme), [s.theme]);
  // change は入力を確定したとき（フォーカス移動か Enter）にだけ発火する。
  // 候補の選択や自動入力では input と同時に来るため、state ではなく入力欄の値を読む。
  const commit = (input: HTMLInputElement) => {
    const theme = input.value.trim();
    if (theme !== s.theme) attempt('テーマの変更', () => api.theme(s.id, theme));
  };
  return (
    <label class="inline-field">
      テーマ
      <input
        class="input input-sm"
        list="theme-options"
        value={value}
        placeholder="未分類"
        onInput={(e) => setValue(e.currentTarget.value)}
        onChange={(e) => commit(e.currentTarget)}
      />
      <datalist id="theme-options">
        {themes.map((t) => <option key={t} value={t} />)}
      </datalist>
    </label>
  );
};

/** 名前は Enter かフォーカスを外したときに確定する。空のまま Enter を押すと、提案された名前を入力欄に入れる。 */
const NameEditor = ({ s }: { s: Session }) => {
  const [value, setValue] = useState(s.name);
  const [thinking, setThinking] = useState(false);
  useEffect(() => setValue(s.name), [s.name]);
  const commit = (input: HTMLInputElement) => {
    const title = input.value.trim();
    if (!title) setValue(s.name);
    else if (title !== s.name) attempt('名前の変更', () => api.title(s.id, title));
  };
  const propose = async (input: HTMLInputElement) => {
    setThinking(true);
    const res = await attempt('名前の提案', () => api.suggestTitle(s.id));
    setThinking(false);
    // 待つ間に入力欄を離れていたら、確定されない名前が表示に残るので入れない。
    if (res && document.activeElement === input) setValue(res.title);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const input = e.currentTarget as HTMLInputElement;
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      // フォーカスを外すと確定するので、先に入力欄の値を戻しておく。
      input.value = s.name;
      setValue(s.name);
      input.blur();
    } else if (e.key === 'Enter' && input.value.trim()) {
      input.blur();
    } else if (e.key === 'Enter' && !thinking) {
      void propose(input);
    }
  };
  return (
    <h1 class="session-name">
      <input
        class="name-input"
        value={value}
        readOnly={thinking}
        aria-label="セッション名"
        title="名前を変えられます。空にして Enter を押すと、名前を提案します。"
        placeholder={thinking ? '名前を考えています…' : '空のまま Enter で名前を提案します'}
        onInput={(e) => setValue(e.currentTarget.value)}
        onKeyDown={onKeyDown}
        onBlur={(e) => commit(e.currentTarget)}
      />
    </h1>
  );
};

const archiveLabel = (s: Session): string => {
  if (s.archived) return 'アーカイブを解除';
  if (s.archiveWhenIdle) return 'アーカイブ待ちをやめる';
  return s.status === 'busy' ? '作業が終わったらアーカイブする' : 'アーカイブする';
};

/** アーカイブの切り替えは、タイトルバー右端のボタンの枠に並べる。アーカイブ待ちの間も押した状態にし、押すとアーカイブ待ちをやめる。 */
/** タイトルバーの右端で、ピン留めとアーカイブを切り替える。ピン留めはセッションの一覧のカードのピンと同じ。 */
const sessionControls = ({ s }: { s: Session }): Control[] => {
  const on = s.archived || !!s.archiveWhenIdle;
  return [
    { kind: 'pin', label: s.pinned ? 'ピン留めを外す' : 'ピン留めして一覧の先頭に出す', pressed: !!s.pinned, onClick: () => void attempt('ピン留めの切り替え', () => api.pin(s.id, !s.pinned)) },
    { kind: 'archive', label: archiveLabel(s), pressed: on, onClick: () => void attempt('アーカイブの切り替え', () => api.archive(s.id, !on)) },
  ];
};

/**
 * バッジの右の × で、バッジを外す。外したバッジは、ブランチや set_task から見つけ直しても出さない。
 * 外した結果がスナップショットで届くまで待たせないよう、押したらすぐ隠し、外せなかったときだけ戻す。
 */
const Removable = ({ s, url, children }: { s: Session; url: string; children: ComponentChildren }) => {
  const [removed, setRemoved] = useState(false);
  if (removed) return null;
  const remove = () => {
    setRemoved(true);
    void attempt('バッジの取り外し', () => api.removeBadge(s.id, url)).then((res) => res === undefined && setRemoved(false));
  };
  return (
    <span class="badge-item">
      {children}
      <button class="badge-remove" title="バッジを外す" aria-label="バッジを外す" onClick={remove}>×</button>
    </span>
  );
};

// バッジがこの数を超えると探しにくくなるので、終わった分をまとめて外すボタンを出す。
const MANY_BADGES = 10;

/** マージ済みとクローズ済みの PR と Issue、完了した JIRA の課題のバッジを、まとめて外す。 */
const RemoveFinished = ({ s }: { s: Session }) => {
  const prs = s.prs ?? [];
  const issues = s.issues ?? [];
  if (prs.length + s.jira.length + issues.length < MANY_BADGES) return null;
  const urls = [
    ...prs.filter((pr) => pr.state !== 'OPEN').map((pr) => pr.url),
    ...s.jira.filter((j) => j.statusCategory === 'done').map((j) => j.url),
    ...issues.filter((i) => i.state !== 'Open').map((i) => i.url),
  ];
  if (!urls.length) return null;
  const remove = () => void attempt('バッジの取り外し', () => Promise.all(urls.map((url) => api.removeBadge(s.id, url))));
  return (
    <button type="button" class="btn btn-sm" title="マージ済み、クローズ済み、完了済みのバッジをまとめて外す" onClick={remove}>
      終わった {urls.length} 件を外す
    </button>
  );
};

/** PR、Issue、JIRA の課題の URL か、セッションのリポジトリの #番号か、課題のキーを打って Enter を押すと、バッジに登録する。#番号と課題のキーは、メッセージ欄と同じく補完する。 */
const BadgeInput = ({ s }: { s: Session }) => {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const completion = useCompletion({ sessionId: s.id, badges: s, forBadge: true }, input, setValue);
  const add = async (e: Event) => {
    e.preventDefault();
    const url = value.trim();
    if (!url || busy) return;
    setBusy(true);
    // PR と Issue は、サーバーが GitHub から読めると確かめてから登録するので、数秒待つことがある。
    const ok = await attempt('バッジの登録', async () => (await api.addBadge(s.id, url), true));
    setBusy(false);
    if (ok) setValue('');
  };
  return (
    <form class="badge-add" onSubmit={add}>
      <input
        ref={input}
        class="input input-sm"
        value={value}
        readOnly={busy}
        aria-label="バッジに登録する URL、#番号、課題のキー"
        title="PR、Issue、JIRA の課題の URL か、このリポジトリの PR や Issue の #番号か、PROJ-123 のような課題のキーを打って Enter を押すと、バッジに登録します。"
        placeholder={busy ? '登録しています…' : 'URL、#番号、課題のキー'}
        aria-autocomplete="list"
        aria-controls={completion.menu ? COMPLETION_ID : undefined}
        aria-activedescendant={completion.menu ? `completion-${completion.menu.active}` : undefined}
        onInput={(e) => {
          setValue(e.currentTarget.value);
          completion.update();
        }}
        onKeyDown={completion.onKeyDown}
        onKeyUp={completion.onKeyUp}
        onClick={completion.update}
        onBlur={completion.close}
      />
      {completion.menu && <CompletionMenu menu={completion.menu} onPick={completion.accept} />}
    </form>
  );
};

/** デンジャラスモードの切り替え。オンの間は、Claude Code が尋ねる権限の確認を、ダッシュボードがすべて許可する。 */
const DangerousToggle = ({ s }: { s: Session }) => (
  <button
    type="button"
    class={`btn btn-sm dangerous-toggle${s.dangerous ? ' btn-danger' : ''}`}
    aria-pressed={!!s.dangerous}
    title={s.dangerous ? 'デンジャラスモードをやめて、権限の確認を尋ねるように戻す' : 'デンジャラスモードにして、コマンドの実行などの権限の確認をすべて許可する'}
    onClick={() => void attempt('デンジャラスモードの切り替え', () => api.dangerous(s.id, !s.dangerous))}
  >
    {s.dangerous ? '⚠ デンジャラスモード' : 'デンジャラスモード'}
  </button>
);

/** send_to_session で、ほかのセッションから受け取るか（既定はオン）と、ほかのセッションへ送ってよいか（既定はオフ）。 */
const MessagingToggles = ({ s }: { s: Session }) => {
  const accept = s.acceptMessages !== false;
  const sendable = !!s.sendMessages;
  return (
    <>
      <button
        type="button"
        class="btn btn-sm messaging-toggle"
        aria-pressed={accept}
        title={accept ? 'ほかのセッションから send_to_session で依頼を受け取っています。押すと受け取らない' : 'ほかのセッションからの send_to_session を断っています。押すと受け取る'}
        onClick={() => void attempt('受信の許可の切り替え', () => api.messaging(s.id, { accept: !accept }))}
      >
        {accept ? '受信: 許可' : '受信: 拒否'}
      </button>
      <button
        type="button"
        class="btn btn-sm messaging-toggle"
        aria-pressed={sendable}
        title={sendable ? 'このセッションは send_to_session でほかのセッションへ送れます。押すと送れなくする' : 'このセッションは send_to_session で送れません。押すと送れるようにする'}
        onClick={() => void attempt('送信の許可の切り替え', () => api.messaging(s.id, { send: !sendable }))}
      >
        {sendable ? '送信: 許可' : '送信: 拒否'}
      </button>
    </>
  );
};

/** 名前の行をウィジェットの見出しにする。状態はウィンドウの中に置き、狭いウィンドウでもタイトルバーを 1 行に保つ。概要は下部に置く。 */
/**
 * 別のセッションの ID を貼って、そのセッションをこのセッションの親か子として結ぶか、関連セッションに登録する。ID は見出しの「ID をコピー」で写す。
 * 親子は start_session で起動したときと同じく、子の画面に親を、親の画面に子を並べる。
 */
const FamilyLink = ({ s }: { s: Session }) => {
  const [value, setValue] = useState('');
  const link = async (as: 'parent' | 'child' | 'related') => {
    const other = value.trim();
    if (!other) return;
    const ok = await attempt(as === 'parent' ? '親の設定' : as === 'child' ? '子の設定' : '関連セッションの登録', () => (as === 'parent' ? api.parent(s.id, other) : as === 'child' ? api.parent(other, s.id) : api.related(s.id, other)));
    if (ok !== undefined) setValue('');
  };
  return (
    <span class="family-form">
      <CopyText text={s.id} title={`${s.id}（押すとセッション ID をコピー）`}>ID をコピー</CopyText>
      <input class="input input-sm" value={value} placeholder="セッション ID を貼る" aria-label="親か子として結ぶか、関連セッションにするセッションの ID" onInput={(e) => setValue(e.currentTarget.value)} />
      <button type="button" class="btn btn-sm" disabled={!value.trim()} onClick={() => void link('parent')}>親にする</button>
      <button type="button" class="btn btn-sm" disabled={!value.trim()} onClick={() => void link('child')}>子にする</button>
      <button type="button" class="btn btn-sm" disabled={!value.trim()} onClick={() => void link('related')}>関連にする</button>
    </span>
  );
};

/** onRemove を渡すと、× で外せる。 */
const SessionLink = ({ c, faded, onRemove }: { c: Session; faded?: boolean; onRemove?: (c: Session) => void }) => (
  <li class={`family-link${faded ? ' related-archived' : ''}`}>
    <StatusDot status={c.status} waitingFor={c.waitingFor} />
    <a href={href.session(c.id)}>{c.name}</a>
    {onRemove && <button type="button" class="badge-remove" aria-label="関連セッションから外す" title="関連セッションから外す" onClick={() => onRemove(c)}>×</button>}
  </li>
);

/** 子や関連セッションの並び。アーカイブ済みは、PR と課題の画面の関連セッションと同じく後ろに薄く出し、2 件以上なら畳む。 */
const SessionLinks = ({ label, list, onRemove }: { label: string; list: Session[]; onRemove?: (c: Session) => void }) => {
  if (!list.length) return null;
  const archived = list.filter((c) => c.archived);
  return (
    <div class="family-children">
      {label}:
      <ul>
        {list.filter((c) => !c.archived).map((c) => <SessionLink key={c.id} c={c} onRemove={onRemove} />)}
        {archived.length === 1 && <SessionLink c={archived[0] as Session} faded onRemove={onRemove} />}
        {archived.length > 1 && (
          <li class="related-archived">
            <details>
              <summary>アーカイブ済み {archived.length} 件</summary>
              <ul>{archived.map((c) => <SessionLink key={c.id} c={c} onRemove={onRemove} />)}</ul>
            </details>
          </li>
        )}
      </ul>
    </div>
  );
};

/**
 * 親と子と関連セッションへのリンク。子は start_session で起動したものと、人間が ID で結んだもの。親は × で外せる。
 * 関連セッションは、人間が登録したものと、チャットに出たセッションの ID。× で外すと、チャットに出ても並べない。
 */
const Family = ({ s, sessions }: { s: Session; sessions: Session[] }) => {
  const parent = s.parent ? sessions.find((p) => p.id === s.parent) : undefined;
  const children = sessions.filter((c) => c.parent === s.id);
  const related = (s.related ?? []).flatMap((id) => sessions.find((x) => x.id === id) ?? []);
  return (
    <div class="head-row family">
      {parent && (
        <span class="family-link">
          親: <StatusDot status={parent.status} waitingFor={parent.waitingFor} />
          <a href={href.session(parent.id)}>{parent.name}</a>
          <button type="button" class="badge-remove" aria-label="親から外す" title="親から外す" onClick={() => void attempt('親から外す', () => api.parent(s.id, ''))}>×</button>
        </span>
      )}
      <SessionLinks label="子" list={children} />
      <SessionLinks label="関連" list={related} onRemove={(c) => void attempt('関連セッションから外す', () => api.related(s.id, c.id, true))} />
      <FamilyLink s={s} />
    </div>
  );
};

const SessionHead = ({ s, themes, sessions }: { s: Session; themes: string[]; sessions: Session[] }) => (
  <>
    <div class="head-row session-title">
      <NameEditor key={s.id} s={s} />
    </div>
    <div class="widget-body session-head">
      <div class="head-row">
        <StatusBadge status={s.status} waitingFor={s.waitingFor} />
        {s.archiveWhenIdle && <Chip title="作業が終わったらアーカイブします">アーカイブ待ち</Chip>}
        <ThemeEditor s={s} themes={themes} />
        <DangerousToggle s={s} />
        <MessagingToggles s={s} />
        <span class="mono muted">
          <CopyText text={s.cwd} title={`${s.cwd}（押すと絶対パスをコピー）`}>{s.repo}</CopyText>
          {s.branch && <> · <CopyText text={s.branch} title="押すとブランチ名をコピー">{s.branch}</CopyText></>}
        </span>
        {/* 前に開いていたときのデータには、PR の一覧が無いことがある。 */}
        {s.prs?.map((pr) => <Removable key={pr.url} s={s} url={pr.url}><PrChips pr={pr} session={s.id} task={ticketStatus(s, pr.url)} /></Removable>)}
        {s.jira.map((j) => <Removable key={j.key} s={s} url={j.url}><JiraChips issues={[j]} session={s.id} taskOf={(url) => ticketStatus(s, url)} /></Removable>)}
        {s.issues?.map((i) => <Removable key={i.url} s={s} url={i.url}><IssueChip issue={i} task={ticketStatus(s, i.url)} /></Removable>)}
        <RemoveFinished s={s} />
        <BadgeInput s={s} />
        {s.attachCommand && (
          <span class="attach">
            <code title="ターミナルで開くコマンド">{s.attachCommand}</code>
            <CopyButton text={s.attachCommand} label="コピー" title="ターミナルで開くコマンドをコピー" />
          </span>
        )}
      </div>
      <Family s={s} sessions={sessions} />
      <Summary s={s} />
    </div>
  </>
);

/**
 * file は、コードの画面へのリンクで開いたファイル。
 * タブを並べた枠は選んでいないタブも隠して描くが、差分を読むと git を何度も動かし、大きな表も描くので、初めて表に出るまでは描かない。
 */
const CodeWidget = ({ s, file }: { s: Session; file?: string }) => {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (shown || !ref.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setShown(true);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [shown]);
  return <WidgetPanel title="コード">{shown ? <CodeView s={s} focus={file} /> : <div ref={ref} />}</WidgetPanel>;
};

const UsageWidget = ({ s }: { s: Session }) => (
  <WidgetPanel title="使用量">
    <UsageView s={s} />
  </WidgetPanel>
);

/**
 * ウィジェットに渡す、このセッションのデータ。docs は present で出した資料とほかのセッションから足した資料、entries はチャットの発言で、jump はそこへ移る先。
 * entries は会話ログを読み終えるまで無く、読めなければ chatError に理由が入る。unread は、送ったメッセージのうち Claude がまだ読んでいないもの。
 */
type SessionData = {
  s: Session;
  themes: string[];
  file?: string;
  outbox: OutboxMessage[];
  docs: DocMeta[];
  entries?: ChatEntry[];
  chatError?: string;
  unread: OutboxMessage[];
  asks: Attention[];
  jump?: Jump;
  onJump: (index: number) => void;
  /** Notion のトークンを設定してあるか。 */
  notion: boolean;
  /** スナップショットをサーバーが作った時刻。 */
  snapshotAt: number;
  /** 一覧に出しているすべてのセッション。PR と課題の画面に、同じものをバッジにしているセッションを並べる。 */
  sessions: Session[];
  /** ゴミ箱に項目があるか。ゴミ箱のアイコンを、紙くずの入った絵にする。 */
  trashed: boolean;
};

const CHAT_WIDGET = 'chat';

const WIDGETS: Record<string, Widget<SessionData>> = {
  head: { title: 'セッション', icon: '🖥️', Body: SessionHead, size: { w: 16, h: 6 }, sketch: 'text', controls: sessionControls },
  diagram: { title: '図解', icon: DIAGRAM_ICON, Body: DiagramIcon, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => launchDiagram(s) },
  // セッションの画面から起動した新規セッションは、そのセッションの作業ディレクトリとテーマで始める。
  newSession: { title: NEW_SESSION_TITLE, icon: NEW_SESSION_ICON, Body: ({ s }) => <NewSessionIcon cwd={s.cwd} theme={s.theme} parent={s.id} />, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => openNewSession(s.cwd, s.theme, undefined, s.id) },
  [EXPLORER_KEY]: { title: EXPLORER_TITLE, icon: EXPLORER_ICON, Body: ({ s }) => <ExplorerIcon cwd={s.cwd} />, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => openExplorer(s.cwd) },
  [IE_KEY]: { title: IE_TITLE, icon: IE_ICON, Body: InternetExplorerIcon, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openInternetExplorer() },
  [NOTEPAD_KEY]: { title: NOTEPAD_TITLE, icon: NOTEPAD_ICON, Body: () => <NotepadIcon />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openNotepad() },
  [PROOFREAD_KEY]: { title: PROOFREAD_TITLE, icon: PROOFREAD_ICON, Body: () => <ProofreadIcon />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openProofread() },
  [TERMINAL_KEY]: { title: TERMINAL_TITLE, icon: TERMINAL_ICON, Body: ({ s }) => <TerminalIcon cwd={s.cwd} />, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => openTerminal(s.cwd) },
  // セッションの画面から開いた FL Connect は、そのセッションにつなぐ。
  [FL_KEY]: { title: FL_TITLE, icon: FL_ICON, Body: ({ s }) => <FlConnectIcon sessionId={s.id} />, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => openFlConnect(s.id) },
  [MM_KEY]: { title: MM_TITLE, icon: MM_ICON, Body: ({ s }) => <MovieMakerIcon sessionId={s.id} />, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => openMovieMaker(s.id) },
  [CDRIP_KEY]: { title: CDRIP_TITLE, icon: CDRIP_ICON, Body: () => <CdRipIcon />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openCdRip() },
  [TRANSLATE_KEY]: { title: TRANSLATE_TITLE, icon: TRANSLATE_ICON, Body: () => <TranslateIcon />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openTranslate() },
  [BOOKMARKS_KEY]: { title: BOOKMARKS_TITLE, icon: BOOKMARKS_ICON, Body: BookmarksIcon, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openBookmarks() },
  [RECYCLE_BIN_KEY]: { title: RECYCLE_BIN_TITLE, icon: RECYCLE_BIN_ICON, Body: ({ trashed }) => <RecycleBinIcon full={trashed} />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openRecycleBin() },
  [LEARN_KEY]: { title: LEARN_TITLE, icon: LEARN_ICON, Body: () => <LearnIcon />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openLearn() },
  [WORKFLOW_KEY]: { title: WORKFLOW_TITLE, icon: WORKFLOW_ICON, Body: () => <WorkflowIcon />, size: { w: 2, h: 3 }, sketch: 'cards', launch: () => openWorkflow() },
  remote: { title: REMOTE_TITLE, icon: REMOTE_ICON, Body: RemoteIcon, size: { w: 2, h: 3 }, sketch: 'cards', launch: ({ s }) => openRemote(s) },
  [CHAT_WIDGET]: { title: 'チャット', icon: '💬', Body: Chat, size: { w: 18, h: ROWS - 6 }, sketch: 'chat' },
  outbox: { title: '送信したメッセージ', icon: '📤', Body: OutboxList, size: { w: 6, h: 10 }, sketch: 'list' },
  tasks: { title: 'タスク', icon: '✅', Body: TaskList, size: { w: 6, h: 8 }, sketch: 'list' },
  // 保存した配置が id で参照するので、shell と Monitor を並べるようにしても id は subagents のまま残す。
  subagents: { title: 'エージェント', icon: '🤖', Body: AgentList, size: { w: 6, h: 6 }, sketch: 'list' },
  docs: { title: '資料', icon: '📄', Body: SessionDocs, size: { w: 6, h: 10 }, sketch: 'list' },
  glossary: { title: '用語集', icon: '📖', Body: Glossary, size: { w: 6, h: 10 }, sketch: 'list' },
  code: { title: 'コード', icon: '💻', Body: CodeWidget, size: { w: COLS, h: ROWS }, sketch: 'code' },
  [PR_WIDGET]: { title: PR_TITLE, icon: GITHUB_ICON, Body: PrWidget, size: { w: 12, h: ROWS - 6 }, sketch: 'text' },
  [JIRA_WIDGET]: { title: JIRA_VIEW_TITLE, icon: JIRA_ICON, Body: JiraWidget, size: { w: 12, h: ROWS - 6 }, sketch: 'text' },
  [SLACK_WIDGET]: { title: SLACK_THREAD_TITLE, icon: '💬', Body: SessionSlack, size: { w: 12, h: ROWS - 6 }, sketch: 'chat', controls: slackThreadControls },
  pr: { title: PR_REVIEW_TITLE, icon: '🔍', Body: PrReview, size: { w: 12, h: ROWS - 6 }, sketch: 'chat' },
  timeline: { title: TIMELINE_TITLE, icon: '📊', Body: ({ s, snapshotAt, settings, onSettings }) => <SessionTimeline now={snapshotAt} current={s.id} settings={settings} onSettings={onSettings} />, size: { w: 12, h: 8 }, sketch: 'chart' },
  usage: { title: '使用量', icon: '📊', Body: UsageWidget, size: { w: COLS, h: ROWS }, sketch: 'chart' },
};

// 初期配置は 1 画面に収め、スクロールしなくても使えるようにする。チャット、コード、PR、PR コメント、JIRA、使用量と、右の一覧は、それぞれ 1 つの枠に重ねてタブで切り替える。
const DEFAULT_LAYOUT: Layout = [
  { id: 'head', x: 0, y: 0, w: 16, h: 6, tabs: [{ id: 'head' }] },
  { id: 'diagram', x: 16, y: 0, w: 2, h: 3, tabs: [{ id: 'diagram' }], free: true },
  { id: 'remote', x: 16, y: 3, w: 2, h: 3, tabs: [{ id: 'remote' }], free: true },
  { id: 'main', x: 0, y: 6, w: 18, h: ROWS - 6, tabs: [{ id: 'chat' }, { id: 'code' }, { id: PR_WIDGET }, { id: 'pr' }, { id: JIRA_WIDGET }, { id: SLACK_WIDGET }, { id: 'usage' }] },
  { id: 'side', x: 18, y: 0, w: 6, h: ROWS, tabs: [{ id: 'outbox' }, { id: 'tasks' }, { id: 'subagents' }, { id: 'docs' }], active: 'tasks' },
];

type DashboardProps = EditProps & { s: Session; tab: SessionTab; file?: string; snapshot: Snapshot };

export const SESSION_KEY = 'session-dashboard';

/** サーバーに保存する前に、ブラウザの SESSION_KEY に保存していた配置。セッション画面を編集していないプリセットは、これで開く。 */
const legacySessionLayout = (): unknown => {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
  } catch {
    return null;
  }
};

/** セッションごとに選んだタブ。セッションの id から、枠の id と選んだタブの id の組へ引く。 */
const SESSION_TABS_KEY = 'session-tabs';
type SessionTabs = Record<string, Record<string, string>>;

const readSessionTabs = (): SessionTabs => {
  try {
    return (JSON.parse(localStorage.getItem(SESSION_TABS_KEY) ?? '{}') as SessionTabs | null) ?? {};
  } catch {
    return {};
  }
};

/** 共通の配置に、このセッションで選んだタブを当てる。枠から外したタブは当てない。 */
const withSessionTabs = (saved: unknown, sessionId: string): unknown => {
  const mine = readSessionTabs()[sessionId];
  if (!mine || !Array.isArray(saved)) return saved;
  return (saved as Partial<Layout[number]>[]).map((p) => {
    const active = p.id === undefined ? undefined : mine[p.id];
    return active && p.tabs?.some((t) => t.id === active) ? { ...p, active } : p;
  });
};

// ponytail: 終わったセッションの分も消さずに残る。数千件で重くなったら、一覧に無いセッションの分を捨てる。
const saveSessionTabs = (sessionId: string, layout: Layout): void => {
  try {
    const all = readSessionTabs();
    all[sessionId] = Object.fromEntries(layout.flatMap((p) => (p.active ? [[p.id, p.active]] : [])));
    localStorage.setItem(SESSION_TABS_KEY, JSON.stringify(all));
  } catch {
    // 保存できなくても、開いている間は選んだタブのまま使える。
  }
};

/** セッションの画面のチャットを出し、bookmarkKey が key の発言へ移る。画面をまだ描いていなければ、描いて会話を読み込んでから移る。 */
export const openChatAt = (sessionId: string, key: string): void => {
  if (currentSessionId() !== sessionId) location.hash = href.session(sessionId);
  showWidget(SESSION_KEY, sessionId, CHAT_WIDGET);
  pickInWidget(CHAT_WIDGET, sessionId, key);
};

const useSessionData = (s: Session, snapshot: Snapshot, file?: string): SessionData => {
  // ツールの呼び出しだけでも発言が増えるので、会話ログが動くたびに取り直す。
  const chat = useFetch(() => api.chat(s.id).then((entries) => ({ id: s.id, entries })), [s.id, s.updatedAt]);
  // 開いた直後と別のセッションへ移った直後だけ砂時計にする。会話が動くたびの取り直しでは出さない。
  useWaitCursor(chat.loading && chat.data?.id !== s.id);
  const entries = chat.data?.id === s.id ? chat.data.entries : undefined;
  const [jump, setJump] = useState<Jump>();
  // ブックマークから頼まれた発言へは、会話を読み込んでから移る。移ったら頼まれたことを忘れ、同じ発言へもう一度移れるようにする。
  const picked = usePicked(CHAT_WIDGET, s.id);
  useEffect(() => {
    if (!picked || !entries) return;
    pickInWidget(CHAT_WIDGET, s.id, '');
    const index = entries.findIndex((e) => bookmarkKey(e) === picked);
    if (index >= 0) setJump({ index });
  }, [picked, entries]);
  // ほかのセッションから足した資料は、リンクやファイルと同じく足した時刻で並べる。
  const shared = new Map((s.sharedDocs ?? []).map((d) => [d.id, d.at]));
  return {
    s,
    themes: snapshot.themes,
    file,
    outbox: snapshot.outbox,
    docs: snapshot.docs.flatMap((d) => {
      const at = shared.get(d.id);
      return d.sessionId === s.id ? [d] : at === undefined ? [] : [{ ...d, createdAt: at }];
    }),
    entries,
    chatError: chat.error,
    // このセッションの会話を読み込むまでは、送ったメッセージがどれも会話に無く見えるので、未読を出さない。
    unread: entries ? unreadMessages(snapshot.outbox, s.id, entries) : [],
    asks: asksOf(snapshot.attention, s.id),
    jump,
    // チャットと同じ枠のタブに重ねていても見えるよう、チャットのタブを前に出してから移る。
    onJump: (index: number) => {
      showWidget(SESSION_KEY, s.id, CHAT_WIDGET);
      setJump({ index });
    },
    notion: !!snapshot.notion,
    snapshotAt: snapshot.now,
    sessions: snapshot.sessions,
    trashed: !!snapshot.trash?.length,
  };
};

/**
 * 配置はすべてのセッションで共通にし、ホームとは別に保存する。タブを重ねた枠で選んだタブは、セッションごとに覚える。
 * コードや使用量の画面へのリンクで開いたときは、そのウィジェットを重ねた枠でそのタブを選び、枠までスクロールする。ファイルを開くときは、コードのウィジェットがそのファイルまで送る。
 */
const SessionDashboard = ({ s, tab, file, snapshot, editing, onEditDone }: DashboardProps) => {
  const data = useSessionData(s, snapshot, file);
  const { current, sessionLayouts } = useDashboards();
  const store = {
    saved: withSessionTabs(sessionLayouts?.[current] ?? legacySessionLayout(), s.id),
    save: (layout: Layout) => {
      saveSessionTabs(s.id, layout);
      saveSessionLayout(current, layout);
    },
  };
  const focus = useMemo<WidgetFocus | undefined>(() => (tab === 'overview' ? undefined : { kind: tab }), [tab, file]);
  useEffect(() => {
    if (focus && !file) document.querySelector(`.widget[data-tabs~="${tab}"]`)?.scrollIntoView({ block: 'start' });
  }, [focus]);
  return (
    <Dashboard
      key={current}
      widgets={WIDGETS}
      defaults={DEFAULT_LAYOUT}
      storageKey={SESSION_KEY}
      store={store}
      scope={s.id}
      focus={focus}
      data={data}
      editing={editing}
      onEditDone={onEditDone}
    />
  );
};

/**
 * 開いたときのスナップショットに無いセッションも、前に開いていたときのデータや分岐した直後のデータに、まだ載っていないだけのことがある。
 * そのため、開いてからスナップショットを取り直し、開いた後に作られたものにも無ければ、見つからないと出す。届くまではスケルトンを出す。
 */
export const SessionPage = ({ id, ...props }: Omit<DashboardProps, 's'> & { id: string }) => {
  const s = props.snapshot.sessions.find((x) => x.id === id);
  const [openedAt] = useState(props.snapshot.now);
  useEffect(() => {
    if (!s) reloadSnapshot();
  }, []);
  // 会話が複製で続くセッションは、複製の画面へ移る。戻るボタンで戻るとまた移るので、履歴を置き換える。
  useEffect(() => {
    if (s?.movedTo) location.replace(href.session(s.movedTo));
  }, [s?.movedTo]);
  if (!s && props.snapshot.now <= openedAt) return <Loading />;
  if (!s) {
    return (
      <div class="card panel">
        <Empty>セッションが見つかりません。</Empty>
        <a href={href.home()}>ホームへ戻る</a>
      </div>
    );
  }
  return <SessionDashboard s={s} {...props} />;
};

const SessionWindow = ({ f, s, snapshot }: { f: Float; s: Session; snapshot: Snapshot }) => (
  <FloatWindow f={f} widgets={WIDGETS} data={useSessionData(s, snapshot)} titleOf={(t) => `${t} - ${s.name}`} />
);

/** セッションが一覧から消えたウィンドウは出さない。保存は残すので、セッションが戻れば、また出す。 */
export const SessionFloat = ({ f, snapshot }: { f: Float; snapshot: Snapshot }) => {
  const s = snapshot.sessions.find((x) => x.id === f.scope);
  return s ? <SessionWindow f={f} s={s} snapshot={snapshot} /> : null;
};
