// ワークフローアプリ。Claude Code のルーティンのように、トリガーでセッションを動かす。ルーティンと違い、手元のダッシュボードで動く。
// 1 つのワークフローは ~/.claude/agents/<id>/ の 1 つのフォルダーにまとめ、フォルダーを写せばほかの人の手元でも動く。
// 指示と model と effort は、同じフォルダーの <id>.md に Claude Code の agent として書く。普段のセッションからもサブエージェントとして呼べる。
// トリガーや動かし方は workflow.json に書く。補助のスクリプトなども同じフォルダーに置ける。
// ダッシュボードが動きを前提にする指示（改善要望の対応など）は plugin の agents/ に同梱し、フォルダーに <id>.md が無ければそれを使う。
// 定義は人間とエージェントが書く。ダッシュボードは書き換えを読み直してすぐ使い、画面で切り替えた ON と OFF と、「設定」で直した項目を書き込む。
// 動きは 1 分ごとに確かめる。時刻のトリガーはその間に過ぎた時刻で、レビュー依頼のトリガーは GitHub の Inbox に新しく現れた PR で、メンションのトリガーは Slack の検索と JIRA のコメントに新しく現れたメンションで動く。
// 改善要望のトリガーは、要望が届いたときと前のウェーブを終えたときにもすぐ確かめる。スレッドのトリガーは、登録した Slack のスレッドに新しく現れた投稿で動く。
// oneshot のワークフローは、セッションを起動せずに、イベントごとに claude -p を 1 回動かす。
import fs from 'node:fs';
import path from 'node:path';
import { WORKFLOW_MARK, COMPACT_WINDOW_MAX, COMPACT_WINDOW_MIN, EFFORT_LEVELS, matchesFilter, TEXT_FILTER_OPS, type TextFilter, THREAD_INTERVAL_DEFAULT, THREAD_INTERVAL_MIN, type BurstKind, type ImproveState, MODELS, type WorkflowDef, type WorkflowInfo, type WorkflowState, type WorkflowTrigger } from '../shared/types.ts';
import { CLAUDE_DIR, isAlive, readLiveSessions } from './claude.ts';
import { archiveSession, COMPACT_COMMAND, compactSession, sendMessage, startTrackedSession } from './deliver.ts';
import { handOverChildren } from './handover.ts';
import { DONE_MARK, feedbackEvent, finishItems, improveWorkflow, onFeedback, pendingItems } from './improve.ts';
import { isOffDay } from '../shared/holidays.ts';
import { githubInbox, jiraMentions } from './integrations.ts';
import { LEARN_DIR } from './reflect.ts';
import { API_KEY_ENV } from './claudeApi.ts';
import { claudeCommand, platform } from './platform.ts';
import { run as runCommand, type RunError } from './run.ts';
import { addSlackReaction, postSlackReply, slackConversation, slackMentions, slackTargetOf } from './slack.ts';
import { DATA_DIR, type FeedbackWave, newId, persist, type SessionMeta, state, touch, type WorkflowRun } from './store.ts';

export const WORKFLOWS_DIR = path.join(CLAUDE_DIR, 'agents');
// ダッシュボードと同じチェックアウトにある plugin の agent。コードと指示の版をそろえるため、インストールした plugin ではなくこちらを読む。
export const BUNDLED_AGENTS_DIR = path.join(import.meta.dirname, '..', '..', 'plugins', 'durun-dashboard', 'agents');
// 1 つのファイルに定義を並べていたころの置き場所。起動したときに、フォルダーへ移す。
const LEGACY_FILE = path.join(DATA_DIR, 'workflows.json');
const SETTINGS_FILE = 'workflow.json';
// 画面はスナップショットのたびに定義を読むので、フォルダーを読み直すのは 1 秒に 1 回までにする。
const RESCAN_MS = 1000;
// agent のフロントマターのうち、ワークフローが読み書きする項目。
const AGENT_KEYS = ['model', 'effort'] as const;
const TICK_MS = 60_000;
// スレッドのトリガーの間隔は秒で決めるので、1 秒ごとに読む時刻が来たかを確かめる。
const THREAD_TICK_MS = 1000;
// スリープ明けなどで長く確かめていなかったときも、丸 1 日より前の時刻では動かさない。
const LOOKBACK_MS = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const SEEN_KEPT = 500;
const MARK = WORKFLOW_MARK;
const DIRECT_SECTION = 'Needs your review';
const MENTION_ERROR = 'Slack のメンションを読めません';
const JIRA_MENTION_ERROR = 'JIRA のメンションを読めません';
const THREAD_ERROR = 'Slack のスレッドを読めません';
// claude -p が曲を探すなど、ツールを何度か呼んでも終わる長さ。
const ONESHOT_TIMEOUT_MS = 5 * 60_000;
// 掃除などの定期のコマンドは長くかかることがあるので、claude -p より長く待つ。
const COMMAND_TIMEOUT_MS = 30 * 60_000;
// 失敗したときにセッションへ渡す出力の末尾の文字数。
const COMMAND_OUTPUT_CHARS = 4000;
const ID_PATTERN = /^[\w-]+$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
// 溜まったイベントを 1 つの依頼にまとめるときの区切り。
const SEPARATOR = '\n\n---\n\n';

type Parsed = { workflows: WorkflowDef[]; error?: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const positiveInt = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);

const intsOf = (v: unknown, ok: (n: number) => boolean): number[] | undefined => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && ok(n)) : undefined);

const triggerOf = (raw: unknown): WorkflowTrigger => {
  if (isObject(raw) && (raw.kind === 'github-review' || raw.kind === 'slack-mention' || raw.kind === 'jira-mention')) return { kind: raw.kind };
  if (isObject(raw) && raw.kind === 'feedback') return { kind: 'feedback' };
  if (isObject(raw) && raw.kind === 'slack-thread' && typeof raw.url === 'string') {
    const target = slackTargetOf(raw.url);
    if (!target || !('thread' in target) || !target.thread) throw new Error(`${raw.url} は Slack のスレッドのリンクではありません`);
    // 文字が空の条件は、どの投稿にも合うか合わないかに決まって意味が無いので捨てる。
    const filters = Array.isArray(raw.filters) ? raw.filters.filter((f): f is TextFilter => isObject(f) && (TEXT_FILTER_OPS as readonly unknown[]).includes(f.op) && typeof f.text === 'string' && f.text !== '').map(({ op, text }) => ({ op, text })) : [];
    const interval = positiveInt(raw.intervalSeconds);
    return { kind: 'slack-thread', url: raw.url, ...(filters.length ? { filters } : {}), ...(interval ? { intervalSeconds: Math.max(interval, THREAD_INTERVAL_MIN) } : {}) };
  }
  if (isObject(raw) && raw.kind === 'schedule' && typeof raw.at === 'string' && TIME_PATTERN.test(raw.at)) {
    const days = intsOf(raw.days, (d) => d >= 0 && d <= 6);
    const dates = intsOf(raw.dates, (d) => d !== 0 && Math.abs(d) <= 31);
    const businessDays = intsOf(raw.businessDays, (d) => d !== 0 && Math.abs(d) <= 23);
    return { kind: 'schedule', at: raw.at, ...(days?.length ? { days } : {}), ...(dates?.length ? { dates } : {}), ...(businessDays?.length ? { businessDays } : {}) };
  }
  throw new Error(`トリガー ${JSON.stringify(raw)} を読めません`);
};

/** agent のファイル。フロントマターの行と、本文。 */
type Agent = { lines: string[]; body: string };

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export const parseAgent = (text: string): Agent => {
  const m = FRONTMATTER.exec(text);
  return m ? { lines: (m[1] ?? '').split(/\r?\n/), body: (m[2] ?? '').trim() } : { lines: [], body: text.trim() };
};

const agentField = (agent: Agent, key: string): string | undefined =>
  agent.lines.map((l) => new RegExp(`^${key}:\\s*(.*)$`).exec(l)?.[1]?.trim().replace(/^["']|["']$/g, '')).find((v) => v !== undefined);

/** フロントマターの model と effort と本文を差し替える。name や description など、ほかの行は書いたまま残す。 */
export const formatAgent = (agent: Agent, fields: { model?: string; effort?: string; prompt: string }): string => {
  const kept = agent.lines.filter((l) => !AGENT_KEYS.some((k) => l.startsWith(`${k}:`)));
  const added = AGENT_KEYS.flatMap((k) => (fields[k] ? [`${k}: ${fields[k]}`] : []));
  return `---\n${[...kept, ...added].join('\n')}\n---\n\n${fields.prompt.trim()}\n`;
};

const isCompactWindow = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= COMPACT_WINDOW_MIN && (v as number) <= COMPACT_WINDOW_MAX;

const agentPath = (dir: string, id: string): string => path.join(dir, `${id}.md`);

const texts = new Map<string, { mtimeMs: number; size: number; text: string }>();
// 更新時刻の刻みが粗いファイルシステムでは、続けて書き直しても更新時刻が変わらないことがある。書かれたばかりのファイルは覚えない。
const SETTLED_MS = 2000;

/** ファイルの中身。定義は 1 秒ごとに読み直し、混んだマシンではファイルを開くのが遅いので、更新時刻と大きさが変わっていなければ前に読んだ中身を返す。 */
const readText = (file: string): string => {
  const { mtimeMs, size } = fs.statSync(file);
  const hit = texts.get(file);
  if (hit?.mtimeMs === mtimeMs && hit.size === size) return hit.text;
  const text = fs.readFileSync(file, 'utf8');
  if (Date.now() - mtimeMs > SETTLED_MS) texts.set(file, { mtimeMs, size, text });
  else texts.delete(file);
  return text;
};

/** 使う agent のファイル。フォルダーの <id>.md を、同梱の agent より先に使う。 */
const agentFileOf = (dir: string, id: string): string => {
  const own = agentPath(dir, id);
  const bundled = agentPath(BUNDLED_AGENTS_DIR, id);
  return !fs.existsSync(own) && fs.existsSync(bundled) ? bundled : own;
};

const readAgent = (file: string): Agent => (fs.existsSync(file) ? parseAgent(readText(file)) : { lines: [], body: '' });

/** workflow.json の設定と agent の指示を合わせて、1 つの定義にする。 */
export const defOf = (id: string, dir: string, raw: unknown, agent: Agent, agentFile = agentPath(dir, id)): WorkflowDef => {
  if (!isObject(raw)) throw new Error(`${id} の ${SETTINGS_FILE} がオブジェクトではありません`);
  const { name, enabled, cwd, theme, triggers, mode, burstMinutes, maxSessions, compact, compactWindow, account, command, sessionOnFailure } = raw;
  const [prompt, model, effort, tools] = [agent.body, agentField(agent, 'model'), agentField(agent, 'effort'), agentField(agent, 'tools')];
  if (!ID_PATTERN.test(id)) throw new Error(`フォルダー名 ${id} は英数字とハイフンで書いてください`);
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error(`${id} の cwd は絶対パスで書いてください`);
  const isCommand = mode === 'command';
  if (isCommand && (typeof command !== 'string' || !command.trim())) throw new Error(`${id} の command に、動かすコマンドを書いてください`);
  // コマンドだけを動かすワークフローは、セッションを起動しないので指示が要らない。
  if (!prompt && !(isCommand && sessionOnFailure !== true)) throw new Error(`${id} の ${agentFile} に指示がありません`);
  // メンションのトリガーごとに burstMinutes を書いた定義も、ワークフローのバースト時間として読む。
  const burst = positiveInt(burstMinutes) ?? (Array.isArray(triggers) ? triggers.map((t) => (isObject(t) ? positiveInt(t.burstMinutes) : undefined)).find(Boolean) : undefined);
  return {
    id,
    dir,
    agentFile,
    name: typeof name === 'string' && name.trim() ? name.trim() : id,
    enabled: enabled === true,
    cwd,
    ...(typeof theme === 'string' && theme.trim() ? { theme: theme.trim() } : {}),
    prompt,
    triggers: Array.isArray(triggers) ? triggers.map(triggerOf) : [],
    mode: mode === 'continue' || mode === 'oneshot' || isCommand ? mode : 'new',
    ...(isCommand ? { command: String(command).trim(), ...(sessionOnFailure === true ? { sessionOnFailure: true } : {}) } : {}),
    ...(burst ? { burstMinutes: burst } : {}),
    ...(mode === 'continue' && compact === true ? { compact: true } : {}),
    ...(mode === 'continue' && isCompactWindow(compactWindow) ? { compactWindow } : {}),
    ...(Number.isInteger(maxSessions) && (maxSessions as number) > 0 ? { maxSessions: maxSessions as number } : {}),
    ...(typeof model === 'string' && (MODELS as readonly string[]).includes(model) ? { model } : {}),
    ...(typeof effort === 'string' && (EFFORT_LEVELS as readonly string[]).includes(effort) ? { effort } : {}),
    ...(mode === 'oneshot' && tools ? { tools } : {}),
    ...(typeof account === 'string' && account ? { account } : {}),
  };
};

/** 1 つのフォルダーを読む。workflow.json が無いフォルダーは、ワークフローではない。 */
const readDir = (dir: string): WorkflowDef | undefined => {
  const id = path.basename(dir);
  let settings: string;
  try {
    settings = readText(path.join(dir, SETTINGS_FILE));
  } catch {
    return undefined;
  }
  try {
    const agentFile = agentFileOf(dir, id);
    return defOf(id, dir, JSON.parse(settings), readAgent(agentFile), agentFile);
  } catch (e) {
    throw new Error(`${id} を読めません: ${(e as Error).message}`);
  }
};

/**
 * root の下のフォルダーからワークフローを読む。読めないフォルダーは動かさずに理由を返し、ほかのワークフローは動かす。
 * 書きかけの定義で動かさないため。
 */
export const scanWorkflows = (root: string): Parsed => {
  const workflows: WorkflowDef[] = [];
  const errors: string[] = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    try {
      const w = readDir(path.join(root, d.name));
      if (w) workflows.push(w);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return { workflows, ...(errors.length ? { error: errors.join('\n') } : {}) };
};

let cache: { at: number; parsed: Parsed } | undefined;

/** 定義を読む。フォルダーが無ければ、定義は無い。 */
const readWorkflows = (): Parsed => {
  const now = Date.now();
  if (!cache || now - cache.at >= RESCAN_MS) {
    try {
      cache = { at: now, parsed: scanWorkflows(WORKFLOWS_DIR) };
    } catch {
      cache = { at: now, parsed: { workflows: [] } };
    }
  }
  return cache.parsed;
};

/** 読み直しを待たずに、書き換えた定義を使う。 */
const forgetWorkflows = (): void => {
  cache = undefined;
};

/**
 * 定義を 1 つのフォルダーに書く。既にあれば書かない。id と prompt と model と effort は agent に、ほかは workflow.json に書く。
 * prompt が無ければ agent は書かず、同梱の agent を使う。agent の description は、普段のセッションがサブエージェントを選ぶときに読む。
 */
const writeWorkflowDir = (def: Record<string, unknown>): void => {
  const { id, prompt, model, effort, ...settings } = def as { id: string; prompt: string; model?: string; effort?: string; name?: unknown };
  const dir = path.join(WORKFLOWS_DIR, id);
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  const name = typeof settings.name === 'string' ? settings.name : id;
  const head = { lines: [`name: ${id}`, `description: ダッシュボードのワークフロー「${name}」の指示`], body: '' };
  if (prompt) fs.writeFileSync(agentPath(dir, id), formatAgent(head, { model, effort, prompt }));
  fs.writeFileSync(path.join(dir, SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`);
  forgetWorkflows();
};

/** 1 つのファイルに並べていた定義を、ワークフローごとのフォルダーへ移す。移したファイルは名前を変えて残す。 */
const migrateLegacyFile = (): void => {
  if (!fs.existsSync(LEGACY_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')) as { workflows?: Record<string, unknown>[] };
    for (const def of raw.workflows ?? []) if (typeof def.id === 'string' && ID_PATTERN.test(def.id)) writeWorkflowDir(def);
    fs.renameSync(LEGACY_FILE, `${LEGACY_FILE}.migrated`);
  } catch (e) {
    console.error(`${LEGACY_FILE} をフォルダーへ移せません: ${(e as Error).message}`);
  }
};

/** 時刻のトリガーの時刻のうち、from より後で to までに過ぎたものがあるか。時刻と曜日は、このマシンの時間帯で数える。 */
type Schedule = Extract<WorkflowTrigger, { kind: 'schedule' }>;

/** 月の中で、前から数えた番号（1 始まり）と、後ろから数えた番号（-1 始まり）の両方で合うか。 */
const nthMatches = (list: number[], index: number, count: number): boolean => list.includes(index + 1) || list.includes(index - count);

/** その日が、曜日と日付と営業日の指定にすべて合うか。 */
export const dayMatches = (t: Schedule, d: Date): boolean => {
  if (t.days && !t.days.includes(d.getDay())) return false;
  const [y, m] = [d.getFullYear(), d.getMonth()];
  const length = new Date(y, m + 1, 0).getDate();
  if (t.dates && !nthMatches(t.dates, d.getDate() - 1, length)) return false;
  if (!t.businessDays) return true;
  const business = Array.from({ length }, (_, i) => i + 1).filter((date) => !isOffDay(new Date(y, m, date)));
  const index = business.indexOf(d.getDate());
  return index >= 0 && nthMatches(t.businessDays, index, business.length);
};

export const scheduleDue = (t: Schedule, from: number, to: number): boolean => {
  const [h = 0, m = 0] = t.at.split(':').map(Number);
  const since = Math.max(from, to - LOOKBACK_MS);
  const day = new Date(since);
  day.setHours(0, 0, 0, 0);
  for (let at = day.getTime(); at <= to; at += DAY_MS) {
    const d = new Date(at);
    d.setHours(h, m, 0, 0);
    if (d.getTime() > since && d.getTime() <= to && dayMatches(t, d)) return true;
  }
  return false;
};

const runOf = (id: string): WorkflowRun => {
  state.workflowRuns ??= {};
  return (state.workflowRuns[id] ??= { queue: [] });
};

/**
 * イベントの内容が指示に埋もれないよう、指示は本文を写さずに agent のファイルを指す。
 * 補助のスクリプトなどは、同じフォルダーにあるので、ファイルの場所から辿れる。
 */
const promptFor = (w: WorkflowDef, event: string): string => `${MARK}「${w.name}」 ${event}\n\n進め方は ${w.agentFile} の指示に従ってください。`;

/**
 * スレッドのトリガーで積んだイベントの返信先。oneshot が失敗したら、ダッシュボードがここへ理由を返信する。
 * ダッシュボードが書いた返信の ts は ownReplies に覚え、新しい投稿として積まない。
 */
// ponytail: メモリに持つだけなので、サーバーを起動し直すと、待っているイベントの返信先と覚えた返信を忘れる。
const replyTargets = new Map<string, { channel: string; thread: string }>();
const ownReplies = new Set<string>();

/** 起動を頼み、id をまだ受け取っていないセッションの数。ワークフローごとに数える。 */
const launching = new Map<string, number>();

const sessionsOf = (id: string) => Object.values(state.sessions).filter((m) => m.workflow === id && !m.archived && !m.movedTo);

/** 動いているセッションの数。入力待ちのものは数えない。 */
const runningCount = (id: string, live = readLiveSessions()): number =>
  (launching.get(id) ?? 0) + sessionsOf(id).filter((m) => (live.get(m.id)?.status ?? 'idle') !== 'idle').length;

/** セッションをまだ受け取っていない改善要望のウェーブ。改善要望はキューが空のときだけ積むので、次に渡す本文に入っている。 */
const unassignedWave = (run: WorkflowRun): FeedbackWave | undefined => (run.feedback && !run.feedback.sessionId ? run.feedback : undefined);

/** onStarted は、起動したセッションを受け取った後に呼ぶ。 */
const launch = (w: WorkflowDef, run: WorkflowRun, text: string, onStarted?: (meta: SessionMeta) => void): void => {
  launching.set(w.id, (launching.get(w.id) ?? 0) + 1);
  run.lastRunAt = Date.now();
  const wave = unassignedWave(run);
  startTrackedSession(w.cwd, text, w.model, w.effort, undefined, w.compactWindow ? { autoCompactWindow: w.compactWindow } : undefined, w.account)
    .then((meta) => {
      Object.assign(meta, { workflow: w.id, title: w.name, ...(w.theme ? { theme: w.theme } : {}) });
      if (w.mode === 'continue') run.sessionId = meta.id;
      if (wave) wave.sessionId = meta.id;
      run.error = undefined;
      onStarted?.(meta);
    })
    .catch((e: Error) => {
      run.error = `セッションを起動できません: ${e.message}`;
      // 起動できないまま毎分やり直さないよう、人間が「実行」を押すまで待つ。
      if (wave) wave.stalled = 'unmarked';
    })
    .finally(() => {
      launching.set(w.id, (launching.get(w.id) ?? 1) - 1);
      touch();
    });
};

/**
 * イベントを 1 つ、claude -p で 1 回動かす。指示はシステムプロンプトに足し、イベントを依頼として渡す。
 * フックと CLAUDE.md を読まないよう設定ファイルは読まず、agent の tools に書いたツールのほかは断る。claude.ai のコネクタは使える。
 * 終えたら、待たせている次のイベントを渡す。
 */
const oneshot = (w: WorkflowDef, run: WorkflowRun, event: string): void => {
  launching.set(w.id, (launching.get(w.id) ?? 0) + 1);
  run.lastRunAt = Date.now();
  const args = [
    '-p', '--no-session-persistence', '--setting-sources', '', '--permission-mode', 'dontAsk',
    ...(w.tools ? ['--allowedTools', w.tools] : []),
    ...(w.model ? ['--model', w.model] : []),
    ...(w.effort ? ['--effort', w.effort] : []),
    '--append-system-prompt', w.prompt,
  ];
  const claude = claudeCommand(args);
  // サブスクリプションの使用制限を減らさないよう、ダッシュボードの API のキーがあれば、そのクレジットで動かす。
  const apiKey = process.env[API_KEY_ENV];
  const env = apiKey ? { ...process.env, ANTHROPIC_API_KEY: apiKey } : undefined;
  runCommand(claude.file, claude.args, { cwd: w.cwd, timeout: ONESHOT_TIMEOUT_MS, input: `${MARK}「${w.name}」 ${event}`, ...(env ? { env } : {}) })
    .then(() => {
      run.error = undefined;
    })
    .catch((e: RunError) => {
      run.error = e.killed ? `claude -p が ${ONESHOT_TIMEOUT_MS / 60_000} 分以内に終わりませんでした` : `claude -p が失敗しました: ${(e.stderr || e.stdout || e.message).trim().slice(-300)}`;
      const target = replyTargets.get(event);
      if (target) {
        postSlackReply(target.channel, target.thread, `ワークフロー「${w.name}」がこの投稿を処理できませんでした。\n理由: ${run.error}`)
          .then((ts) => ts && ownReplies.add(ts))
          .catch((err: Error) => {
            run.error += `（スレッドにも返信できません: ${err.message}）`;
          });
      }
    })
    .finally(() => {
      replyTargets.delete(event);
      launching.set(w.id, (launching.get(w.id) ?? 1) - 1);
      dispatch(w);
      persist();
    });
};

/**
 * イベントを 1 つ受けて、command をシェルで動かす。LLM は使わない。
 * 失敗したら理由を画面に出し、sessionOnFailure なら、指示とコマンドの出力を渡して新しいセッションを起動する。終えたら、待たせている次のイベントを渡す。
 */
const runShell = (w: WorkflowDef, run: WorkflowRun, event: string): void => {
  launching.set(w.id, (launching.get(w.id) ?? 0) + 1);
  run.lastRunAt = Date.now();
  const { file, args } = platform.shellCommand(w.command ?? '');
  runCommand(file, typeof args === 'string' ? [args] : args, { cwd: w.cwd, timeout: COMMAND_TIMEOUT_MS, windowsVerbatimArguments: typeof args === 'string' })
    .then(() => {
      run.error = undefined;
    })
    .catch((e: RunError) => {
      const why = (name: string): string => (e.killed ? `${name}が ${COMMAND_TIMEOUT_MS / 60_000} 分以内に終わりませんでした` : typeof e.code === 'number' ? `${name}が終了コード ${e.code} で失敗しました` : `${name}を動かせませんでした`);
      const output = `${e.stdout ?? ''}${e.stderr ? `\n${e.stderr}` : ''}`.trim() || e.message;
      run.error = `${why('コマンド')}: ${output.slice(-300)}`;
      if (w.sessionOnFailure) launch(w, run, promptFor(w, `${event}\n${why(`コマンド「${w.command}」`)}。出力の末尾:\n\`\`\`\n${output.slice(-COMMAND_OUTPUT_CHARS)}\n\`\`\``));
    })
    .finally(() => {
      launching.set(w.id, (launching.get(w.id) ?? 1) - 1);
      dispatch(w);
      persist();
    });
};

/** 引き継いでいるセッション。会話を引き継いだ複製へ移っていたら、複製をたどる。アーカイブしていたら無い。 */
/** 会話を引き継いだ複製へ移ったセッションは、いちばん新しい複製の id にする。 */
const latestSession = (id: string | undefined): string | undefined => {
  for (let meta = id ? state.sessions[id] : undefined; meta?.movedTo; meta = state.sessions[meta.movedTo]) id = meta.movedTo;
  return id;
};

const continuedSession = (run: WorkflowRun): string | undefined => {
  const id = latestSession(run.sessionId);
  const meta = id ? state.sessions[id] : undefined;
  return meta && !meta.archived ? id : undefined;
};

const queueTo = (sessionId: string, texts: string[]): void => {
  for (const text of texts) state.queue.push({ id: newId(), sessionId, text, createdAt: Date.now() });
};

/**
 * 引き継いでいるセッションへ依頼を送る。動いているセッションにはチャットのキューに積み、送らせる。止まっているセッションには、送って再開させる。
 * compact なら、前回までの会話を compact してから送る。止まっているセッションは compact で再開させ、依頼はその後ろのキューに積む。
 */
const deliverTo = (w: WorkflowDef, sessionId: string, text: string): void => {
  const live = readLiveSessions().has(sessionId);
  if (live) return queueTo(sessionId, w.compact ? [COMPACT_COMMAND, text] : [text]);
  if (!w.compact) return void sendMessage(sessionId, text);
  compactSession(sessionId, state.sessions[sessionId]?.cwd ?? w.cwd)
    .then(() => queueTo(sessionId, [text]))
    // compact できなくても、イベントは落とさずに送る。
    .catch((e: Error) => {
      runOf(w.id).error = `セッションを compact できません: ${e.message}`;
      sendMessage(sessionId, text);
    })
    .finally(touch);
};

/** 溜まっているイベントをすべて取り出し、1 つの依頼にまとめる。 */
const takeAll = (w: WorkflowDef, run: WorkflowRun): string => promptFor(w, run.queue.splice(0).join(SEPARATOR));

/**
 * 待たせているイベントを、渡せるようになったら 1 つの依頼にまとめて渡す。
 * 渡せるのは、新しいセッションなら同時に動かす数に空きがあるとき、引き継ぐセッションなら作業中でないとき。それまではワークフローのキューに溜める。
 */
const dispatch = (w: WorkflowDef): void => {
  const run = runOf(w.id);
  if (!run.queue.length) return;
  if (w.mode === 'command') {
    while (run.queue.length && (launching.get(w.id) ?? 0) < (w.maxSessions ?? 1)) runShell(w, run, run.queue.shift() ?? '');
    return touch();
  }
  if (w.mode === 'oneshot') {
    // 投稿ごとに返信するよう、イベントはまとめずに 1 つずつ渡す。
    while (run.queue.length && (launching.get(w.id) ?? 0) < (w.maxSessions ?? 1)) oneshot(w, run, run.queue.shift() ?? '');
    return touch();
  }
  if (w.mode === 'new') {
    if (runningCount(w.id) >= (w.maxSessions ?? 1)) return;
    launch(w, run, takeAll(w, run));
    return touch();
  }
  // 起動を待っている間は、次のイベントを同じセッションへ送るため、id が分かるまで待つ。
  if (launching.get(w.id)) return;
  const sessionId = continuedSession(run);
  if (sessionId && readLiveSessions().get(sessionId)?.status === 'busy') return;
  if (sessionId) {
    run.lastRunAt = Date.now();
    const wave = unassignedWave(run);
    if (wave) wave.sessionId = sessionId;
    deliverTo(w, sessionId, takeAll(w, run));
  } else launch(w, run, takeAll(w, run));
  touch();
};

/** イベントの内容だけを溜め、依頼の形には渡すときにまとめる。 */
const enqueue = (w: WorkflowDef, event: string): void => {
  runOf(w.id).queue.push(event);
};

const hasFeedback = (w: WorkflowDef): boolean => w.triggers.some((t) => t.kind === 'feedback');

const UNMARKED_ERROR = `セッションが「${DONE_MARK}」を書かずに止まりました。セッションで続けるか、「実行」で次のウェーブを始めます。`;
const NOTHING_DONE_ERROR = `対応を終えた要望が「${DONE_MARK}」にありませんでした。新しい要望が届くか、「実行」で次のウェーブを始めます。`;

/** ワークフローに移したときに動いていた改善のセッション。プロセスが消えたら忘れる。 */
const legacyWaveAlive = (): boolean => {
  const run = state.improve?.run;
  if (run && isAlive(run.pid)) return true;
  if (run) state.improve = undefined;
  return false;
};

/**
 * 改善要望のトリガーを持つワークフローに、たまった要望を 1 つのウェーブとして積む。
 * 前のウェーブが終わるまでと、ウェーブが済んだ要望の無いまま止まって待機している間は積まない。アーカイブしたウェーブは止まったとみなす。
 */
const checkFeedback = (list: WorkflowDef[]): void => {
  const items = pendingItems();
  if (!list.length || !items.length || legacyWaveAlive()) return;
  for (const w of list) {
    const run = runOf(w.id);
    const wave = run.feedback;
    if (wave && !wave.stalled && wave.sessionId && state.sessions[wave.sessionId]?.archived) {
      wave.stalled = 'unmarked';
      run.error = UNMARKED_ERROR;
    }
    if (wave || run.queue.length || runningCount(w.id) > 0) continue;
    run.feedback = { items };
    enqueue(w, feedbackEvent(items));
  }
};

const activeFeedback = (): WorkflowDef[] => readWorkflows().workflows.filter((w) => w.enabled && hasFeedback(w));

/** 改善要望のトリガーをすぐ確かめ、積んだウェーブを渡す。 */
const kickFeedback = (): void => {
  const list = activeFeedback();
  checkFeedback(list);
  for (const w of list) dispatch(w);
  persist();
};

/**
 * 要望が届いたら、済んだ要望が無いまま止まって待機していたウェーブを解き、次のウェーブを始める。
 * 1 つのセッションを引き継ぐワークフローは、印を書かずに止まったウェーブも解く。次のウェーブも同じセッションに届くので、前のウェーブの続きを任せられる。
 */
const feedbackArrived = (): void => {
  for (const w of activeFeedback()) {
    const run = runOf(w.id);
    const stalled = run.feedback?.stalled;
    if (!(stalled === 'nothing-done' || (stalled === 'unmarked' && w.mode === 'continue'))) continue;
    run.feedback = undefined;
    run.error = undefined;
  }
  kickFeedback();
};

/**
 * セッションが応答を終えたとき（Stop）に呼ぶ。改善要望のウェーブなら、最後の発言の「対応した要望:」で済んだ要望を移し、次のウェーブを始める。
 * 印が無ければ、バックグラウンドのコマンドを待っているか人間に任せているので、次のウェーブを始めずに待つ。後で印を書いて止まれば、そこで区切る。
 * ワークフローに移す前の改善のセッションも、同じく済んだ要望を移す。
 */
export const endFeedbackWave = (sessionId: string, message: string | undefined): void => {
  const meta = state.sessions[sessionId];
  if (meta?.improver) {
    if (finishItems(sessionId, message) !== undefined && state.improve?.run?.sessionId === sessionId) state.improve = undefined;
    return kickFeedback();
  }
  const run = meta?.workflow ? state.workflowRuns?.[meta.workflow] : undefined;
  const wave = run?.feedback;
  // 引き継ぐセッションは、親セッションを新しくする前に渡したウェーブも区切れる。
  if (!run || !wave || ![wave.sessionId, run.sessionId].some((id) => id && latestSession(id) === sessionId)) return;
  const done = finishItems(sessionId, message);
  if (done) {
    run.feedback = undefined;
    run.error = undefined;
  } else {
    wave.stalled = done === undefined ? 'unmarked' : 'nothing-done';
    run.error = done === undefined ? UNMARKED_ERROR : NOTHING_DONE_ERROR;
  }
  touch();
  kickFeedback();
};

/** レビュー依頼のトリガーを持つワークフローに、新しく届いた依頼を積む。初めて読んだときに届いていた依頼では動かない。 */
const checkReviews = async (list: WorkflowDef[], now: number): Promise<void> => {
  if (!list.length) return;
  const prs = (await githubInbox()).find((s) => s.title === DIRECT_SECTION)?.prs ?? [];
  for (const w of list) {
    const run = runOf(w.id);
    const fresh = run.seenPrs ? prs.filter((pr) => !run.seenPrs?.includes(pr.url)) : [];
    enqueueEvents(w, 'github-review', fresh.map((pr) => `${pr.repo}#${pr.number} ${pr.title}\n${pr.url}`), now);
    run.seenPrs = [...new Set([...prs.map((pr) => pr.url), ...(run.seenPrs ?? [])])].slice(0, SEEN_KEPT);
  }
};

// メンションの本文は依頼に写さず、Claude が URL から読む。
const EVENT_HEADER: Record<BurstKind, string> = {
  'github-review': 'GitHub で自分へのレビュー依頼が届きました:',
  'slack-mention': 'Slack で自分へのメンションが届きました:',
  'jira-mention': 'JIRA で自分へのメンションが届きました:',
};

const eventRequest = (kind: BurstKind, texts: string[]): string => `${EVENT_HEADER[kind]}\n${texts.join('\n')}`;

/** イベントを積む。ワークフローに burstMinutes があれば、まとめて渡すまで待たせる。 */
const enqueueEvents = (w: WorkflowDef, kind: BurstKind, texts: string[], now: number): void => {
  if (!texts.length) return;
  if (!w.burstMinutes) return texts.forEach((t) => enqueue(w, eventRequest(kind, [t])));
  const run = runOf(w.id);
  run.bursts ??= {};
  const burst = (run.bursts[kind] ??= { texts: [], lastAt: now });
  burst.texts.push(...texts);
  burst.lastAt = now;
};

/** 最後のイベントから burstMinutes が過ぎたバーストを、トリガーの種類ごとに 1 つの依頼にまとめて積む。 */
export const flushBursts = (w: WorkflowDef, run: WorkflowRun, now: number): string[] => {
  const flushed: string[] = [];
  for (const kind of Object.keys(run.bursts ?? {}) as BurstKind[]) {
    const burst = run.bursts?.[kind];
    if (!burst || now - burst.lastAt < (w.burstMinutes ?? 0) * 60_000) continue;
    delete run.bursts?.[kind];
    flushed.push(eventRequest(kind, burst.texts));
  }
  return flushed;
};

/** メンションのトリガーを持つワークフローに、新しく届いた Slack のメンションを積む。初めて読んだときに届いていたメンションでは動かない。 */
const checkMentions = async (list: WorkflowDef[], now: number): Promise<void> => {
  if (!list.length) return;
  const mentions = await slackMentions();
  for (const w of list) {
    const run = runOf(w.id);
    const fresh = run.seenMentions ? mentions.filter((m) => !run.seenMentions?.includes(m.url)) : [];
    // 検索の結果は新しい順なので、古いものから積む。
    enqueueEvents(w, 'slack-mention', fresh.reverse().map((m) => m.url), now);
    run.seenMentions = [...new Set([...mentions.map((m) => m.url), ...(run.seenMentions ?? [])])].slice(0, SEEN_KEPT);
    if (run.error?.startsWith(MENTION_ERROR)) run.error = undefined;
  }
};

/** JIRA のメンションのトリガーを持つワークフローに、新しく届いたコメントでのメンションを積む。初めて読んだときに届いていたメンションでは動かない。 */
const checkJiraMentions = async (list: WorkflowDef[], now: number): Promise<void> => {
  if (!list.length) return;
  const mentions = await jiraMentions();
  for (const w of list) {
    const run = runOf(w.id);
    const fresh = run.seenJira ? mentions.filter((m) => !run.seenJira?.includes(m.url)) : [];
    enqueueEvents(w, 'jira-mention', fresh.reverse().map((m) => m.url), now);
    run.seenJira = [...new Set([...mentions.map((m) => m.url), ...(run.seenJira ?? [])])].slice(0, SEEN_KEPT);
    if (run.error?.startsWith(JIRA_MENTION_ERROR)) run.error = undefined;
  }
};

type ThreadTrigger = Extract<WorkflowTrigger, { kind: 'slack-thread' }>;

/**
 * スレッドのトリガー 1 つについて、スレッドに新しく届いた投稿を 1 つずつ積む。初めて読んだときに届いていた投稿では動かない。
 * filters に合わない投稿は、積まずに読んだことにする。
 */
const checkThread = async (w: WorkflowDef, t: ThreadTrigger): Promise<void> => {
  const run = runOf(w.id);
  const target = slackTargetOf(t.url);
  if (!target) return;
  const { channel, thread, messages } = await slackConversation(target, true);
  const last = run.seenThreads?.[t.url];
  const fresh = last ? messages.filter((m) => Number(m.ts) > Number(last)) : [];
  for (const m of fresh) {
    if (ownReplies.has(m.ts) || !(t.filters ?? []).every((f) => matchesFilter(m.text, f))) continue;
    const event = `Slack のスレッド ${t.url} に新しい投稿が届きました。\nチャンネル: ${channel}\nスレッドの親の ts: ${thread}\n投稿の ts: ${m.ts}\n投稿者: ${m.user}\n\n${m.text}`;
    if (thread) replyTargets.set(event, { channel, thread });
    enqueue(w, event);
    // 投稿した人に、受け取ったことを見せる。付けられなくても、イベントは動かす。
    addSlackReaction(channel, m.ts, 'eyes').catch((e: Error) => {
      run.error = `${THREAD_ERROR}: リアクションを付けられません: ${e.message}`;
    });
  }
  const newest = messages.at(-1)?.ts;
  if (newest) (run.seenThreads ??= {})[t.url] = newest;
};

/** ワークフローとスレッドごとの、最後に読み始めた時刻。読んでいる間は inFlight に入れ、重ねて読まない。 */
const threadPolledAt = new Map<string, number>();
const threadInFlight = new Set<string>();

/**
 * スレッドのトリガーは、ほかのトリガーの 1 分ごとの確認とは別に、トリガーごとの間隔で読む。
 * 投稿を積んだら、次の 1 分を待たずにすぐ渡す。
 */
const threadTick = (): void => {
  const now = Date.now();
  for (const w of readWorkflows().workflows.filter((d) => d.enabled)) {
    for (const t of w.triggers) {
      if (t.kind !== 'slack-thread') continue;
      const key = `${w.id} ${t.url}`;
      if (threadInFlight.has(key) || now - (threadPolledAt.get(key) ?? 0) < (t.intervalSeconds ?? THREAD_INTERVAL_DEFAULT) * 1000) continue;
      threadPolledAt.set(key, now);
      threadInFlight.add(key);
      const run = runOf(w.id);
      checkThread(w, t)
        .then(() => {
          if (run.error?.startsWith(THREAD_ERROR)) run.error = undefined;
          dispatch(w);
        })
        .catch((e: Error) => {
          run.error = `${THREAD_ERROR}: ${e.message}`;
        })
        .finally(() => {
          threadInFlight.delete(key);
          persist();
        });
    }
  }
};

/** kind のトリガーを持つワークフローについて check を動かし、読めなければ理由をそれぞれに残す。 */
const checkEvents = async (active: WorkflowDef[], kind: WorkflowTrigger['kind'], label: string, check: (list: WorkflowDef[]) => Promise<void>): Promise<void> => {
  const list = active.filter((w) => w.triggers.some((t) => t.kind === kind));
  try {
    await check(list);
  } catch (e) {
    for (const w of list) runOf(w.id).error = `${label}: ${(e as Error).message}`;
  }
};

const tick = async (): Promise<void> => {
  const now = Date.now();
  const from = state.workflowCheckedAt ?? now;
  state.workflowCheckedAt = now;
  const active = readWorkflows().workflows.filter((w) => w.enabled);
  for (const w of active) {
    const due = w.triggers.find((t): t is Extract<WorkflowTrigger, { kind: 'schedule' }> => t.kind === 'schedule' && scheduleDue(t, from, now));
    if (due) enqueue(w, `時刻のトリガー（${due.at}）で動きました。`);
  }
  await checkEvents(active, 'github-review', 'レビュー依頼を読めません', (list) => checkReviews(list, now));
  await checkEvents(active, 'slack-mention', MENTION_ERROR, (list) => checkMentions(list, now));
  await checkEvents(active, 'jira-mention', JIRA_MENTION_ERROR, (list) => checkJiraMentions(list, now));
  checkFeedback(active.filter(hasFeedback));
  for (const w of active) {
    const run = runOf(w.id);
    for (const text of flushBursts(w, run, now)) enqueue(w, text);
    dispatch(w);
  }
  persist();
};

/**
 * 改善要望の自動実装の設定を、改善要望のトリガーを持つワークフローの定義へ移す。既にそのワークフローがあれば、設定は捨てる。
 * 定義を読めないときは、人間が直すまで移さない。動いていたウェーブは、終わるまで覚えておく。
 */
const migrateImprove = (): void => {
  const legacy = state.improve;
  if (!legacy || (legacy.enabled === undefined && !legacy.model && !legacy.effort)) return;
  const { workflows, error } = readWorkflows();
  if (error) return;
  if (!workflows.some(hasFeedback)) writeWorkflowDir(improveWorkflow(workflows.some((w) => w.id === 'improve') ? 'improve-feedback' : 'improve', legacy));
  state.improve = legacy.run && isAlive(legacy.run.pid) ? { run: { sessionId: legacy.run.sessionId, pid: legacy.run.pid } } : undefined;
  persist();
};

/**
 * 学習アプリが自分で学習していたころの設定を、plugin に同梱した learn の agent を使うワークフローの定義へ移す。
 * 定期実行の ON と OFF は、時刻のトリガーを持つワークフローの ON と OFF に引き継ぐ。前回の学習の時刻は、learn_digest が集め始める時刻にする。
 */
const migrateLearn = (): void => {
  const legacy = state.learn;
  if (!legacy || (legacy.scheduled === undefined && !legacy.runs)) return;
  const { workflows, error } = readWorkflows();
  if (error) return;
  if (!workflows.some((w) => w.id === 'learn')) {
    // 人間が作業を止めた夜のうちに動かす。
    writeWorkflowDir({ id: 'learn', name: '人間の指示から学習', enabled: legacy.scheduled === true, cwd: LEARN_DIR, triggers: [{ kind: 'schedule', at: '05:00' }], mode: 'new' });
  }
  fs.mkdirSync(LEARN_DIR, { recursive: true });
  state.learn = { digestedAt: legacy.digestedAt ?? legacy.runs?.[0]?.at };
  persist();
};

/** サーバーを起動したときに呼ぶ。止まっていた間に過ぎた時刻のトリガーも、丸 1 日前の分まで拾う。 */
export const startWorkflows = (): void => {
  migrateLegacyFile();
  migrateImprove();
  migrateLearn();
  onFeedback(feedbackArrived);
  void tick();
  setInterval(() => void tick(), TICK_MS).unref();
  setInterval(threadTick, THREAD_TICK_MS).unref();
};

const findDef = (id: string): WorkflowDef => {
  const w = readWorkflows().workflows.find((d) => d.id === id);
  if (!w) throw new Error(`ワークフロー ${id} がありません`);
  return w;
};

/**
 * 画面の「今すぐ実行」。OFF のワークフローも動かす。改善要望のトリガーを持つなら、待機を解いて、たまった要望でウェーブを始める。
 * manual でなければ、ほかのワークフローが curl で起こしたものとして、OFF のワークフローは動かさない。
 */
export const runWorkflow = (id: string, manual = true): void => {
  const w = findDef(id);
  if (!manual && !w.enabled) return;
  const run = runOf(w.id);
  let started = false;
  if (hasFeedback(w) && pendingItems().length) {
    run.feedback = undefined;
    run.error = undefined;
    checkFeedback([w]);
    started = !!run.feedback;
  }
  if (!started) enqueue(w, manual ? '人間が「今すぐ実行」で動かしました。' : 'ほかのワークフローから起こされました。');
  dispatch(w);
  persist();
};

/**
 * 引き継ぐセッションのワークフローで、親セッションだけを新しくする。指示を書き換えた後に、子セッションとのつながりを保ったまま新しい指示で始め直すために使う。
 * 新しいセッションを起動し、前のセッションの子セッションと登録したタスクを付け替えてから、前のセッションをアーカイブする。待たせているイベントは新しいセッションに渡す。
 */
export const renewWorkflowSession = (id: string): void => {
  const w = findDef(id);
  if (w.mode !== 'continue') throw new Error('親セッションを新しくできるのは、1 つのセッションを引き継ぐワークフローだけです');
  const run = runOf(w.id);
  const old = continuedSession(run);
  if (!old) throw new Error('引き継いでいるセッションがありません。「実行」で新しく起動します');
  if (launching.get(w.id)) throw new Error('セッションを起動しているところです');
  const children = Object.values(state.sessions).filter((m) => m.parent === old && !m.movedTo && !m.archived).length;
  // 前のセッションに渡したウェーブは、たまった要望とまとめて新しいセッションに渡し直す。前のセッションの「対応した要望:」は、アーカイブした後には届かない。
  if (hasFeedback(w)) {
    run.feedback = undefined;
    run.error = undefined;
    const items = pendingItems();
    if (items.length) {
      run.feedback = { items };
      run.queue.push(feedbackEvent(items));
    }
  }
  const note = `指示を新しくするため、親セッションを新しくしました。前の親セッションが起動した子セッション ${children} 件と、前の親が登録したタスクを引き継いでいます。子セッションは list_sessions で確かめ、これまでどおり send_to_session と archive_session で扱ってください。`;
  launch(w, run, promptFor(w, [note, ...run.queue.splice(0)].join(SEPARATOR)), (meta) => {
    const from = state.sessions[old];
    if (!from) return;
    handOverChildren(state.sessions, from, meta);
    archiveSession(from);
  });
  touch();
};

/** 書き換える前の workflow.json と agent。 */
const filesOf = (id: string) => {
  const dir = path.join(WORKFLOWS_DIR, id);
  if (!ID_PATTERN.test(id) || !fs.existsSync(path.join(dir, SETTINGS_FILE))) throw new Error(`ワークフロー ${id} がありません`);
  const settingsFile = path.join(dir, SETTINGS_FILE);
  const agentFile = agentFileOf(dir, id);
  return { dir, settingsFile, agentFile, agent: readAgent(agentFile), settings: JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown> };
};

const writeSettings = (file: string, settings: Record<string, unknown>): void => {
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  forgetWorkflows();
  touch();
};

/** ON と OFF を切り替える。 */
export const setWorkflowEnabled = (id: string, enabled: boolean): void => {
  const { settingsFile, settings } = filesOf(id);
  writeSettings(settingsFile, { ...settings, enabled });
};

// 画面の「設定」で直す項目のうち、workflow.json に書くもの。id と ON と OFF は直さない。指示と model と effort は agent に書く。
const EDITABLE = ['name', 'cwd', 'theme', 'triggers', 'burstMinutes', 'mode', 'compact', 'compactWindow', 'maxSessions', 'account', 'command', 'sessionOnFailure'] as const;

/**
 * 画面の「設定」で直した項目を書き込む。送らなかった項目は消して既定に戻す。読めない値なら書かずに理由を返す。
 * workflow.json と agent の、画面が触らない項目と書き方は、人間とエージェントが書いたまま残す。
 */
export const updateWorkflow = (id: string, body: unknown): void => {
  if (!isObject(body)) throw new Error('設定がオブジェクトではありません');
  const { dir, settingsFile, agentFile, agent, settings } = filesOf(id);
  const next = { ...settings };
  for (const key of EDITABLE) {
    if (body[key] === undefined || body[key] === null) delete next[key];
    else next[key] = body[key];
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const agentText = formatAgent(agent, { model: str(body.model), effort: str(body.effort), prompt: typeof body.prompt === 'string' ? body.prompt : '' });
  const nextAgent = parseAgent(agentText);
  defOf(id, dir, next, nextAgent, agentFile);
  // 同梱の agent を使っているときは、指示か model か effort を変えたときだけ、フォルダーに <id>.md を書いて上書きする。
  const own = agentPath(dir, id);
  const same = nextAgent.body === agent.body && AGENT_KEYS.every((k) => agentField(nextAgent, k) === agentField(agent, k));
  if (agentFile === own || !same) fs.writeFileSync(own, agentText);
  writeSettings(settingsFile, next);
};

// 相談の指示は plugin のスキルにあり、人間が明示的に呼んだときだけ読まれる。普段のセッションの文脈を使わないため。
const CONSULT_SKILL = '/durun-dashboard:workflow-consult';

const consultPrompt = (target: WorkflowDef | undefined): string => (target ? `${CONSULT_SKILL} ${target.id}` : CONSULT_SKILL);

/** エージェントと相談してワークフローを作るか変えるセッションを起動し、その id を返す。id を渡すと、そのワークフローを変える相談にする。 */
export const consultWorkflow = async (id?: string): Promise<{ sessionId: string }> => {
  const target = id ? findDef(id) : undefined;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const meta = await startTrackedSession(DATA_DIR, consultPrompt(target));
  meta.title = target ? `ワークフロー「${target.name}」の相談` : 'ワークフローの相談';
  touch();
  return { sessionId: meta.id };
};

const infoOf = (w: WorkflowDef, live: ReturnType<typeof readLiveSessions>): WorkflowInfo => {
  const run = state.workflowRuns?.[w.id];
  return { ...w, running: runningCount(w.id, live), queued: run?.queue.length ?? 0, sessionId: run && w.mode === 'continue' ? continuedSession(run) : undefined, lastRunAt: run?.lastRunAt, error: run?.error };
};

export const workflowState = (): WorkflowState => {
  const { workflows, error } = readWorkflows();
  const live = readLiveSessions();
  return { dir: WORKFLOWS_DIR, workflows: workflows.map((w) => infoOf(w, live)), error };
};

/** 改善要望への対応の様子。改善要望のトリガーを持つワークフローのうち、ON のものを優先して 1 つ見せる。 */
export const improveState = (): ImproveState => {
  const items = pendingItems();
  const w = readWorkflows().workflows.filter(hasFeedback).sort((a, b) => Number(b.enabled) - Number(a.enabled))[0];
  const legacy = legacyWaveAlive() ? state.improve?.run : undefined;
  const run = w ? state.workflowRuns?.[w.id] : undefined;
  const wave = legacy ? undefined : run?.feedback;
  const running = !!legacy || (!!wave && !wave.stalled);
  const inWave = running ? (wave?.items ?? items) : [];
  return {
    pending: items.filter((f) => !inWave.includes(f)).length,
    workflow: w && {
      id: w.id,
      name: w.name,
      enabled: w.enabled,
      running,
      sessionId: legacy?.sessionId ?? wave?.sessionId,
      current: running ? `${inWave.length} 件の要望のウェーブ` : undefined,
      error: run?.error,
    },
  };
};

/** セッションのバッジに出す、起動したワークフローの名前。定義を消していたら id を出す。 */
export const workflowNameOf = (id: string | undefined): string | undefined => (id ? (readWorkflows().workflows.find((w) => w.id === id)?.name ?? id) : undefined);
