// 本物の claude で、会話の縦の 1 本を項目ごとに確かめる。人間が走らせる（認証は利用者のいつものログインを使う）。
// サーバーを別のポートとデータで起こし、claude を haiku で何度か起動する（本物のトークンを少し使う）。
// 終わり方（Ctrl+C を含む）によらず、この回が作った作業場・会話ログ・セッション記録を消す。--keep で作業場と会話ログを残す。
// ~/.claude.json の projects の項目は、利用者のファイルなので残る。
// 1 項目が失敗しても次へ進み、最後に項目ごとの結果をまとめる。所要時間の見込みは 10〜18 分（各項目に上限がある）。
// 引き取りの項目では OS の端末が開く。案内が出たら、その端末で /exit を打つ（人の操作を 3 分まで待つ）。
// durun-os の端末の項目は、サーバーが持つ端末で claude --resume を起こし、/exit もスクリプトが打つ（人の操作は要らない）。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { currentPlatform, killProcessTree } from '../claude-link/src/platform.ts';
import { cleanupRun, WORK_PREFIX } from './sessionCheckCleanup.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.DURUN_OS_PORT ?? '7362';
const BASE = `http://127.0.0.1:${PORT}`;
// Claude Code が記録に書く cwd は実体のパスなので、片付けで比べられるように揃える。
const WORK = realpathSync.native(mkdtempSync(join(tmpdir(), WORK_PREFIX)));
const DATA = join(WORK, 'data');
const INDEX_DIR = join(DATA, 'transcript-index');
const MODEL = process.env.DURUN_OS_CHECK_MODEL ?? 'haiku';
// --accounts を付けると、別のアカウントで続ける項目も確かめる（途中で人間のサインインを待つ）。
const ACCOUNTS = process.argv.includes('--accounts');
const env = { ...process.env, DURUN_OS_PORT: PORT, DURUN_OS_DATA_DIR: DATA };

/** 途中で替える先のモデル。MODEL と違うもの。 */
const OTHER_MODEL = MODEL === 'sonnet' ? 'haiku' : 'sonnet';
const LIMIT = { turn: 120_000, delivery: 30_000, hooks: 30_000, permission: 180_000, interrupt: 120_000, restart: 60_000, compact: 240_000, clear: 180_000, command: 120_000, recorded: 5_000, commands: 1_200_000, rewind: 300_000, human: 180_000, handover: 600_000 };
const PROMPTS = {
  plain: '1 から 5 までの数を、1 行に 1 つずつ書いてください。ツールは使わないでください。',
  // AskUserQuestion は利用者の許可の設定に関わらず、必ず答えを待つ。Bash などは設定で許可済みだと確認が出ない。
  ask: 'AskUserQuestion ツールで「好きな色はどれですか」と、赤・青の 2 択で 1 回だけ質問してください。答えを受け取ったら、その色の名前だけを答えてください。',
  held: '「了解」とだけ答えてください。ツールは使わないでください。',
  long: '1 から 300 までの数を、1 行に 1 つずつ省略せずに書いてください。ツールは使わないでください。',
  attached: '添えた画像の色を漢字 1 文字で、続けて、添えたファイルに書いてある合言葉をそのまま答えてください。ツールは使わないでください。',
  write1: 'Write ツールで、今の作業フォルダに rewind.txt を作り、中身を「一」の 1 文字だけにしてください。終わったら「済み」とだけ答えてください。',
  write2: 'Write ツールで rewind.txt の中身を「二」の 1 文字だけに書き換えてください。終わったら「済み」とだけ答えてください。',
  contextOpen: 'durun-os ツールを 1 回だけ、command に "context open"、args に {"title": "確かめの資料", "body": "# 確かめ\\n会話から開いた資料です。"} を渡して呼んでください。呼び終えたら「済み」とだけ答えてください。',
  reviewRequest: 'durun-os ツールを 1 回だけ、command に "review request"、args に {"summary": "確かめの変更です。", "from": "HEAD"} を渡して呼んでください。呼び終えたら「済み」とだけ答えて、ターンを終えてください。',
  reviewAnswer: '頼まれた差分のレビューです。指摘はありません。「受け取った」とだけ答えてください。ツールは使わないでください。',
  contextStart: 'durun-os ツールを 1 回だけ、command に "context start"、args に {"prompt": "durun-os ツールの context tell で、依頼した会話へ「届いた」と送ってください。送ったら「済み」とだけ答えてください。", "role": "確かめ"} を渡して呼んでください。呼び終えたら「済み」とだけ答えてください。後で別の会話から発言が届いたら「了解」とだけ答えてください。',
  handoverSeed: '合言葉は「青い鯨」です。覚えて、「了解」とだけ答えてください。ツールは使わないでください。引き継ぎ書を頼まれたら、合言葉を必ず書いてください。',
  handoverSelf: 'durun-os ツールを 1 回だけ、command に "context handover"、args に {"note": "合言葉は「青い鯨」。次の一手: 合言葉だけを答えて終わる。"} を渡して呼んでください。呼び終えたら「済み」とだけ答えてください。',
};
const HANDOVER_WORD = '青い鯨';
const CONTEXT_DOC_TITLE = '確かめの資料';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const servers = new Set();
let cleaning;

/** 立てたサーバーを子ごと止めてから片付ける。何度呼んでも 1 回だけ走る。 */
const cleanup = () =>
  (cleaning ??= (async () => {
    const platform = currentPlatform();
    for (const p of servers) if (p.exitCode === null && p.signalCode === null) await killProcessTree(platform, p.pid).catch(() => p.kill());
    for (const note of await cleanupRun({ work: WORK, platform, keep: process.argv.includes('--keep') })) console.log(note);
  })());

const abortRun = (why) => {
  console.log(`\n中断します（${why}）。片付けます。`);
  process.exitCode = 1;
  void cleanup().finally(() => process.exit());
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => abortRun(signal));
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, (e) => abortRun(e?.stack ?? String(e)));

const startServer = () =>
  new Promise((resolve, reject) => {
    // 片付けを始めた後に起こすと、止める相手から漏れる。
    if (cleaning) return reject(new Error('中断しました'));
    const p = spawn(process.execPath, [join(ROOT, 'server/src/main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    servers.add(p);
    p.stdout.on('data', (b) => String(b).includes('durun-os server:') && resolve(p));
    p.on('exit', (code) => reject(new Error(`サーバーが終わりました（${code}）`)));
  });

const api = (token) => async (method, path, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'x-durun-token': token, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${value.error ?? res.status}`);
  return value;
};

/** バスの SSE を読み、届いた BusMessage を on に渡す。 */
const listen = async (token, on, signal) => {
  const res = await fetch(`${BASE}/api/host/bus`, { headers: { 'x-durun-token': token }, signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read().catch(() => ({ done: true }));
    if (done) return;
    buf += value;
    const chunks = buf.split('\n\n');
    buf = chunks.pop() ?? '';
    for (const c of chunks) if (c.startsWith('data: ')) on(JSON.parse(c.slice(6)));
  }
};

/** 動いているサーバーと、バスから集めた記録。waitFor は記録が変わるたびに条件を確かめる。 */
const connect = async () => {
  const server = await startServer();
  const token = readFileSync(join(DATA, 'native-token'), 'utf8').trim();
  const call = api(token);
  const states = new Map(); // 会話 id -> 状態の遷移
  const latest = new Map(); // 会話 id -> 最新の Conversation
  const deliveries = new Map(); // 会話 id -> clientId ごとの状態の遷移
  const drafts = new Map(); // 会話 id -> 書き途中の数
  const ptys = new Map(); // 端末の id -> { output, exit }
  const waiters = new Set();
  const abort = new AbortController();
  const wake = () => waiters.forEach((w) => w());
  const onMessage = (m) => {
    if (m.kind !== 'delta') return;
    if (m.resource === 'conversations') {
      for (const c of m.patch.upsert) {
        latest.set(c.id, c);
        const seq = states.get(c.id) ?? [];
        if (seq.at(-1) !== c.state) states.set(c.id, [...seq, c.state]);
      }
    }
    if (m.resource.startsWith('deliveries/')) {
      const id = m.resource.slice('deliveries/'.length);
      const byClient = deliveries.get(id) ?? new Map();
      for (const d of m.patch.upsert) byClient.set(d.clientId, [...(byClient.get(d.clientId) ?? []), d.state]);
      deliveries.set(id, byClient);
    }
    if (m.resource.startsWith('pty/')) {
      const id = m.resource.slice('pty/'.length);
      const t = ptys.get(id) ?? { output: '' };
      if (m.patch.data) t.output += m.patch.data;
      if (m.patch.exit !== undefined) t.exit = m.patch.exit;
      ptys.set(id, t);
    }
    if (m.resource.startsWith('conversation/')) {
      const id = m.resource.slice('conversation/'.length);
      const n = [...(m.patch.append ?? []), ...(m.patch.update ?? [])].filter((i) => i.draft).length;
      drafts.set(id, (drafts.get(id) ?? 0) + n);
    }
    wake();
  };
  void listen(token, onMessage, abort.signal).catch(() => undefined);
  const waitFor = (what, pred, ms) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => (waiters.delete(check), reject(new Error(`${what} が ${ms / 1000} 秒以内に起きませんでした`))), ms);
      const check = () => {
        if (!pred()) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
      check();
    });
  return { server, call, states, latest, deliveries, drafts, ptys, waitFor, stop: () => (abort.abort(), server.kill()) };
};

/** 会話を始め、履歴と送信の資源を開いておく（開いていない会話の差分は流れない）。 */
const startConversation = async (s, permissionMode) => {
  const c = await s.call('POST', '/api/host/conversations', { cwd: WORK, model: MODEL, ...(permissionMode ? { permissionMode } : {}) });
  await s.call('GET', `/api/host/resources/${encodeURIComponent(`conversation/${c.id}`)}`);
  await s.call('GET', `/api/host/resources/${encodeURIComponent(`deliveries/${c.id}`)}`);
  return c;
};

const send = (s, id, text, attachments) => {
  const clientId = `check-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return s.call('POST', `/api/host/conversations/${id}/send`, { clientId, text, ...(attachments ? { attachments } : {}) }).then((d) => ({ clientId, delivery: d }));
};

/** mark の後に working を経て idle になった。 */
const turnDone = (s, id, mark) => () => {
  const after = (s.states.get(id) ?? []).slice(mark);
  const w = after.indexOf('working');
  return w >= 0 && after.slice(w).includes('idle');
};
const mark = (s, id) => (s.states.get(id) ?? []).length;
const failedReason = (s, id) => (s.latest.get(id)?.state === 'failed' ? s.latest.get(id).reason : undefined);

const results = [];
const check = async (name, limitMs, fn) => {
  const started = Date.now();
  let timer;
  try {
    const detail = await Promise.race([fn(), new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(`上限 ${limitMs / 1000} 秒を超えました`)), limitMs)))]);
    results.push({ name, ok: true, detail });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
  } finally {
    clearTimeout(timer);
  }
  const r = results.at(-1);
  console.log(`${r.ok ? '通った　' : '通らなかった'} ${name}（${((Date.now() - started) / 1000).toFixed(1)} 秒）${r.detail ? ` ${r.detail}` : ''}`);
};

const ORDER = ['queued', 'writing', 'accepted', 'recorded'];
const inOrder = (seen) => {
  let at = -1;
  for (const state of ORDER) {
    const i = seen.indexOf(state, at + 1);
    if (i < 0) return false;
    at = i;
  }
  return true;
};

const firstServer = async () => {
  const s = await connect();
  const ctx = { s };
  try {
    await check('基本: 会話を始めて発言を送ると、書き途中が流れてターンが終わる', LIMIT.turn, async () => {
      ctx.c = await startConversation(s, 'default');
      const m = mark(s, ctx.c.id);
      ctx.plain = await send(s, ctx.c.id, PROMPTS.plain);
      await s.waitFor('ターンの終わり', () => failedReason(s, ctx.c.id) !== undefined || turnDone(s, ctx.c.id, m)(), LIMIT.turn);
      const reason = failedReason(s, ctx.c.id);
      if (reason) throw new Error(`会話が failed（${reason}）`);
      const n = s.drafts.get(ctx.c.id) ?? 0;
      if (n === 0) throw new Error('書き途中が 1 回も流れませんでした');
      return `書き途中 ${n} 回`;
    });
    await check('送信の状態: queued → writing → accepted → recorded', LIMIT.delivery, async () => {
      const seen = () => s.deliveries.get(ctx.c?.id)?.get(ctx.plain?.clientId) ?? [];
      await s.waitFor('recorded', () => seen().includes('recorded') || seen().includes('failed'), LIMIT.delivery).catch(() => undefined);
      if (!inOrder(seen())) throw new Error(`届いた状態: ${seen().join(' → ') || '無し'}`);
      return seen().join(' → ');
    });
    await check('フック: hooks が off でも silent でもない', LIMIT.hooks, async () => {
      const until = Date.now() + LIMIT.hooks - 2_000;
      for (;;) {
        const now = (await s.call('GET', '/api/host/conversations')).find((x) => x.id === ctx.c?.id);
        if (now && now.hooks.state !== 'off' && now.hooks.state !== 'silent') return `hooks ${now.hooks.state}`;
        if (Date.now() > until) throw new Error(`hooks ${now?.hooks.state ?? '（会話が無い）'}`);
        await sleep(1_000);
      }
    });
    await check('アカウント: 起動のついでに既定のアカウントの身元（メールか組織）を覚える', LIMIT.delivery, async () => {
      const def = (await s.call('GET', '/api/host/accounts')).find((a) => a.id === 'default');
      if (!def?.identity?.email && !def?.identity?.organization) throw new Error(`身元がありません: ${JSON.stringify(def)}`);
      const limit = def.limit ? `、上限 ${def.limit.state}` : '、上限の知らせはまだ無し';
      // 使用量は知らせに載った分だけを覚えるので、実物で何が届くかを出して見る。
      return `${def.identity.email ?? '?'}（${def.identity.plan ?? 'プラン不明'}）${limit}、使用量 ${JSON.stringify(def.usage ?? null)}`;
    });
    if (ACCOUNTS) await check('別のアカウントで続ける: 既定で始めた会話を、別にサインインしたアカウントで同じ id のまま resume できる', LIMIT.turn + 600_000, () => switchFlow(s, ctx.c));
    await check('確認待ちと答え: AskUserQuestion で waiting → 答える → ターンが続く。確認中の発言は held で、答えた後に流れる', LIMIT.permission, () => permissionFlow(s));
    await check('割り込み: 書き途中が流れ始めたら interrupt でターンが止まる', LIMIT.interrupt, () => interruptFlow(s));
    await check('コンテキスト: 会話が durun-os context open を呼ぶと、資料が会話のコンテキストに載る', LIMIT.turn, () => contextOpenFlow(s, ctx));
    await check('レビューの依頼: 会話が durun-os review request を呼ぶと待ちに載ってターンが終わり、答えが次の発言として届く', LIMIT.turn * 2, () => reviewFlow(s));
    await check('会話を足す: 会話が durun-os context start で会話を足し、足した会話が context tell で返すと、送り手つきで履歴に載る', LIMIT.turn * 2, () => contextStartFlow(s, ctx));
    await check('引き継ぎ: 人間が始めると会話が引き継ぎ書を書いて止まり、次の会話が続ける。次の会話が自分で始めても、ターンの終わりに切り替わる', LIMIT.turn * 5, () => contextHandoverFlow(s, ctx));
    await check('引き取り: 端末で続ける → 端末で動いている間の引き取りは断る → /exit の後に引き取ると同じ id で続く', LIMIT.handover, () => handoverFlow(s));
    await check('durun-os の端末: 端末で続ける → TUI が描かれ、送信と引き取りは断る → /exit で持つ会話に戻り、同じ id で続く', LIMIT.handover, () => durunTerminalFlow(s));
    ctx.items = (await s.call('GET', `/api/host/conversations/${ctx.c.id}/history`)).items;
  } finally {
    s.stop();
  }
  return ctx;
};

/** 人間が Enter を押すまで待つ。別のアカウントへのサインインは人間の操作なので、その間だけ止める。 */
const waitEnter = () => new Promise((resolve) => process.stdin.once('data', resolve));

const switchFlow = async (s, c) => {
  const acc = await s.call('POST', '/api/host/accounts', { label: '確かめ', kind: 'profile' });
  if (acc.login !== 'needed') throw new Error(`足したばかりのアカウントが未ログインになっていません: ${acc.login}`);
  const dir = join(DATA, 'accounts', acc.id);
  console.log(`\n別の端末で次を打ち、既定とは別のアカウントで /login して /exit してから、ここで Enter を押してください。\n  CLAUDE_SECURESTORAGE_CONFIG_DIR="${dir}" claude\n`);
  await waitEnter();
  const r = await s.call('POST', `/api/host/conversations/${c.id}/account`, { account: acc.id, confirm: true });
  if (!r.ok) throw new Error(`切り替えを断られました: ${r.reason}`);
  const m = mark(s, c.id);
  await send(s, c.id, PROMPTS.held);
  await s.waitFor('ターンの終わり', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m)(), LIMIT.turn);
  if (failedReason(s, c.id)) throw new Error(`別のアカウントでの resume が通りませんでした（${failedReason(s, c.id)}）`);
  const accounts = await s.call('GET', '/api/host/accounts');
  const def = accounts.find((a) => a.id === 'default')?.identity;
  const added = accounts.find((a) => a.id === acc.id);
  const other = added?.identity;
  if (!other) throw new Error('新しいアカウントの身元を覚えていません');
  // 身元が分かれば、アカウントの一覧は「確認済み」になる。
  if (added.login) throw new Error(`身元を聞けたのに、ログインの様子が ${added.login} のままです`);
  if (def && def.email === other.email && def.organization === other.organization) throw new Error(`既定と同じ身元でした（${other.email}）。別のアカウントでサインインしてください`);
  const now = (await s.call('GET', '/api/host/conversations')).find((x) => x.id === c.id);
  if (now?.claudeSessionId !== c.claudeSessionId) throw new Error('session id が変わりました');
  return `${def?.email ?? '?'} → ${other.email ?? '?'}、同じ id で続いた。後で ${dir} で /logout してください`;
};

const permissionFlow = async (s) => {
  const c = await startConversation(s, 'default');
  const m = mark(s, c.id);
  await send(s, c.id, PROMPTS.ask);
  const asked = () => (s.latest.get(c.id)?.pending?.length ?? 0) > 0;
  // 確認が出ないままターンが終わったら、上限まで待たずに理由を返す。
  await s.waitFor('確認待ち', () => asked() || failedReason(s, c.id) !== undefined || turnDone(s, c.id, m)(), LIMIT.permission);
  if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
  if (!asked()) throw new Error('確認が出ないままターンが終わりました');
  const pending = s.latest.get(c.id).pending[0];
  if (pending.kind !== 'question') throw new Error(`確認の種類が question ではなく ${pending.kind}`);
  const q = pending.questions[0];
  const answers = q ? { [q.question]: q.options?.[0]?.label ?? '赤' } : {};
  if (s.latest.get(c.id).state !== 'waiting') throw new Error(`状態が waiting ではなく ${s.latest.get(c.id).state}`);
  const held = await send(s, c.id, PROMPTS.held);
  await s.waitFor('held', () => (s.deliveries.get(c.id)?.get(held.clientId) ?? []).includes('held'), 15_000);
  const after = mark(s, c.id);
  await s.call('POST', `/api/host/conversations/${c.id}/answer`, { pendingId: pending.id, answer: { kind: 'question', answers } });
  await s.waitFor('held の送信が流れる', () => ['writing', 'accepted', 'recorded'].some((x) => (s.deliveries.get(c.id)?.get(held.clientId) ?? []).includes(x)), 30_000);
  await s.waitFor('ターンの終わり', turnDone(s, c.id, after), LIMIT.permission);
  const items = (await s.call('GET', `/api/host/conversations/${c.id}/history`)).items;
  if (!items.some((i) => i.kind === 'tool')) throw new Error('履歴にツールの項目がありません');
  return `質問「${q?.question ?? '?'}」に「${Object.values(answers)[0] ?? '?'}」と答えた。held の送信は ${(s.deliveries.get(c.id).get(held.clientId)).join(' → ')}`;
};

const interruptFlow = async (s) => {
  const c = await startConversation(s, 'default');
  await send(s, c.id, PROMPTS.long);
  await s.waitFor('書き途中の最初', () => (s.drafts.get(c.id) ?? 0) > 0 || failedReason(s, c.id) !== undefined, LIMIT.interrupt);
  if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
  if (s.latest.get(c.id)?.can.interrupt !== true) throw new Error(`can.interrupt が真ではありません: ${JSON.stringify(s.latest.get(c.id)?.can.interrupt)}`);
  const m = mark(s, c.id);
  await s.call('POST', `/api/host/conversations/${c.id}/interrupt`);
  await s.waitFor('idle', () => (s.states.get(c.id) ?? []).slice(m).includes('idle'), 30_000);
  return `止まるまでに書き途中 ${s.drafts.get(c.id)} 回`;
};

/** 引き取りの判定の材料を 1 行にする。part が now なら今探した結果、last なら最後の引き取りが見た結果。 */
const liveness = async (s, id, part = 'now') => {
  const fmt = (scan) => `[${scan.records.map((r) => `pid ${r.pid} ${r.alive ? '生' : '死'}（signal ${r.signal}, 記録の開始 ${r.startedAtMs ?? '-'}, OS の開始 ${r.osStartMs ?? '-'}）`).join(' / ') || '無し'}、--resume ${scan.resumers.join(',') || '無し'}]`;
  try {
    const v = await s.call('GET', `/api/host/conversations/${id}/liveness`);
    return part === 'now' ? `opening ${v.opening} ${fmt(v.now)}` : v.last.map(fmt).join(' → ') || '無し';
  } catch (e) {
    return `読めませんでした（${e.message}）`;
  }
};

/** 人の操作を頼む案内。BEL で音を鳴らし、罫線で囲んでほかの出力に埋もれないようにする。 */
const announce = (lines) => {
  const rule = '━'.repeat(40);
  process.stdout.write(`\x07\n${rule}\n${lines.map((l) => `　▶ ${l}`).join('\n')}\n${rule}\n\n`);
};

const handoverFlow = async (s) => {
  const c = await startConversation(s, 'default');
  const m = mark(s, c.id);
  await send(s, c.id, PROMPTS.held);
  await s.waitFor('最初のターンの終わり', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m)(), LIMIT.turn);
  if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
  await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'external' });
  const released = Date.now();
  const since = () => `${((Date.now() - released) / 1000).toFixed(1)} 秒`;
  await s.waitFor('見るだけになる', () => s.latest.get(c.id)?.ownership === 'observed', 15_000);
  // スクリプトは裏のプロセスから動くので、端末の窓は前に出ずタスクバーで点滅することがある。音と目立つ案内で知らせる。
  announce(['OS の端末を開きました。', 'タスクバーで点滅している端末の窓を開き、信頼の確認が出たら答えてください。', '/exit はまだ打たないでください。']);
  // 端末へ渡した直後は starting（端末の claude の記録を待つ間）。記録が現れると idle などに変わる。
  const adoptRefusal = () =>
    s.call('POST', `/api/host/conversations/${c.id}/adopt`).then(
      () => undefined,
      (e) => e.message,
    );
  const whileOpening = await adoptRefusal();
  if (!whileOpening) throw new Error('端末の起動を待つ間の引き取りが通りました');
  await s.waitFor('端末の claude が動き出す', () => !['stopped', 'starting'].includes(s.latest.get(c.id)?.state), LIMIT.human);
  const started = since();
  const before = await liveness(s, c.id);
  const refused = await adoptRefusal();
  // 通ってしまったら、サーバーが見た判定の材料（記録・PID・--resume のプロセス・開始時刻）を出して切り分けられるようにする。
  if (!refused) throw new Error(`端末で動いている間の引き取りが通りました（端末の claude を見たのは渡して ${started} 後）。引き取りの前: ${before}。引き取りが見たもの: ${await liveness(s, c.id, 'last')}`);
  announce([`端末の claude が動き出しました（渡して ${started} 後）。`, '開いた端末で /exit を打ってください（3 分待ちます）。']);
  await s.waitFor('端末の終了', () => s.latest.get(c.id)?.state === 'stopped', LIMIT.human);
  const adopted = await s.call('POST', `/api/host/conversations/${c.id}/adopt`);
  if (adopted.ownership !== 'owned') throw new Error(`引き取った後も ${adopted.ownership}`);
  if (adopted.claudeSessionId !== c.claudeSessionId) throw new Error(`session id が変わりました（${c.claudeSessionId} → ${adopted.claudeSessionId}）`);
  const m2 = mark(s, c.id);
  await send(s, c.id, PROMPTS.held);
  await s.waitFor('引き取った後のターン', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m2)(), LIMIT.turn);
  if (failedReason(s, c.id)) throw new Error(`引き取った後に failed（${failedReason(s, c.id)}）`);
  const items = (await s.call('GET', `/api/host/conversations/${c.id}/history`)).items;
  const users = items.filter((i) => i.kind === 'user').length;
  if (users < 2) throw new Error(`履歴の発言が ${users} 件（端末の前と引き取った後の 2 件以上のはず）`);
  return `端末の claude を見たのは渡して ${started} 後。断った理由「${whileOpening}」「${refused}」。id ${c.claudeSessionId.slice(0, 8)} のまま、履歴 ${items.length} 件`;
};

/** 端末の出力から色や位置の指示を外す。TUI の画面の文字を探すため。 */
const plainText = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)/g, '');

const durunTerminalFlow = async (s) => {
  const c = await startConversation(s, 'default');
  const m = mark(s, c.id);
  await send(s, c.id, PROMPTS.held);
  await s.waitFor('最初のターンの終わり', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m)(), LIMIT.turn);
  if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
  const pty = await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal', cols: 120, rows: 40 });
  if (!pty?.id) throw new Error('端末の id が返りませんでした');
  await s.waitFor('書き手が terminal になる', () => s.latest.get(c.id)?.writer === 'terminal', 15_000);
  // TUI が最初の画面を描くまで待つ。初めてのディレクトリの信頼の確認が出たら、出力に残るので下の失敗の理由で分かる。
  await s.waitFor('TUI の描画', () => plainText(s.ptys.get(pty.id)?.output ?? '').trim().length > 0, 60_000);
  await sleep(5_000);
  const refusedSend = await send(s, c.id, PROMPTS.held).then(() => undefined, (e) => e.message);
  if (!refusedSend) throw new Error('端末の間の送信が通りました');
  const refusedAdopt = await s.call('POST', `/api/host/conversations/${c.id}/adopt`).then(() => undefined, (e) => e.message);
  if (!refusedAdopt) throw new Error('端末の間の引き取りが通りました');
  await s.call('POST', `/api/host/ptys/${pty.id}/write`, { data: '/exit\r' });
  await s.waitFor('TUI の終了', () => s.ptys.get(pty.id)?.exit !== undefined, 60_000).catch((e) => {
    throw new Error(`${e.message}。端末の末尾: ${plainText(s.ptys.get(pty.id)?.output ?? '').slice(-400)}`);
  });
  await s.waitFor('持つ会話に戻る', () => s.latest.get(c.id)?.ownership === 'owned' && s.latest.get(c.id)?.writer === 'none', 15_000);
  const m2 = mark(s, c.id);
  await send(s, c.id, PROMPTS.held);
  await s.waitFor('戻った後のターン', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m2)(), LIMIT.turn);
  if (failedReason(s, c.id)) throw new Error(`戻った後に failed（${failedReason(s, c.id)}）`);
  const latest = s.latest.get(c.id);
  if (latest.claudeSessionId !== c.claudeSessionId) throw new Error(`session id が変わりました（${c.claudeSessionId} → ${latest.claudeSessionId}）`);
  return `終了コード ${s.ptys.get(pty.id).exit}。断った理由「${refusedSend}」「${refusedAdopt}」`;
};

/** 持つセッションは会話の id を入れた URL で durun-os の MCP を受け取る。ホストがいないので葉は開かないが、資料は残る。 */
const contextOpenFlow = async (s, ctx) => {
  const c = await startConversation(s, 'default');
  if (!c.context) throw new Error('会話にコンテキストがありません');
  const m = mark(s, c.id);
  await send(s, c.id, PROMPTS.contextOpen);
  await s.waitFor('ターンの終わり', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m)(), LIMIT.turn);
  if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
  const read = await s.call('GET', `/api/host/contexts/${c.context}`);
  const ref = read.refs.find((r) => r.title === CONTEXT_DOC_TITLE);
  if (!ref) {
    const tools = (await s.call('GET', `/api/host/conversations/${c.id}/history`)).items.flatMap((i) => i.parts.filter((p) => p.type === 'toolUse').map((p) => p.name));
    throw new Error(`資料が載りませんでした。呼んだツール: ${tools.join(', ') || '無し'}`);
  }
  if (ref.addedBy.kind !== 'agent' || ref.addedBy.id !== c.id) throw new Error(`足した送り手が違います: ${JSON.stringify(ref.addedBy)}`);
  ctx.contextDoc = { context: c.context, ref: ref.id };
  return `資料「${ref.title}」がコンテキスト ${c.context.slice(0, 8)} に載った`;
};

/** 会話が頼んだレビューが待ちに載り、頼んだターンは待たずに終わり、人間の答えが次のターンの発言として届くことまでを見る。 */
const reviewFlow = async (s) => {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@example.com', ...args], { cwd: WORK, encoding: 'utf8' }).trim();
  const reviews = async () => (await s.call('GET', '/api/host/resources/reviews')).value;
  try {
    git('init', '-q', '-b', 'main');
    for (const text of ['一', '二']) {
      writeFileSync(join(WORK, 'review.txt'), `${text}\n`);
      git('add', 'review.txt');
      git('commit', '-q', '-m', text);
    }
    const c = await startConversation(s, 'default');
    await turn(s, c.id, PROMPTS.reviewRequest);
    const asked = (await reviews()).find((r) => r.conversation === c.id);
    if (!asked) throw new Error('頼みが載りませんでした');
    const range = `${git('rev-parse', 'HEAD~1')}..${git('rev-parse', 'HEAD')}`;
    if (asked.base !== range) throw new Error(`範囲が ${asked.base}（期待 ${range}）`);
    const m = mark(s, c.id);
    await s.call('POST', `/api/host/reviews/${asked.id}/answer`, { clientId: `check-review-${Date.now()}`, text: PROMPTS.reviewAnswer });
    await s.waitFor('答えを受けたターンの終わり', () => failedReason(s, c.id) !== undefined || turnDone(s, c.id, m)(), LIMIT.turn);
    if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
    if ((await reviews()).some((r) => r.id === asked.id)) throw new Error('答えた頼みが残っています');
    return `範囲 ${range.slice(0, 7)}..${range.slice(42, 49)} を頼み、答えでターンが続いた`;
  } finally {
    // ほかの項目の会話に、git のリポジトリとして見せない。
    rmSync(join(WORK, '.git'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
};

/** 送り手が会話の発言。会話ログの行に、送信の表の送り手が付いて読めたもの。 */
const agentSaid = async (s, id, from) => (await historyOf(s, id)).filter((i) => i.kind === 'user' && i.sender?.kind === 'agent' && i.sender.id === from);

/** 足した会話も durun-os の MCP を受け取り、自分から返せることまでを見る。 */
const contextStartFlow = async (s, ctx) => {
  const c = await startConversation(s, 'default');
  await send(s, c.id, PROMPTS.contextStart);
  const until = Date.now() + LIMIT.turn * 2 - 5_000;
  for (;;) {
    if (failedReason(s, c.id)) throw new Error(`会話が failed（${failedReason(s, c.id)}）`);
    const { members } = await s.call('GET', `/api/host/contexts/${c.context}`);
    const added = members.find((m) => m.startedBy.kind === 'agent' && m.startedBy.id === c.id);
    const asked = added ? await agentSaid(s, added.conversation, c.id) : [];
    const replied = added ? await agentSaid(s, c.id, added.conversation) : [];
    if (asked.length && replied.length && [c.id, added.conversation].every((id) => s.latest.get(id)?.state === 'idle')) {
      ctx.contextPair = { from: c.id, to: added.conversation };
      return `会話 ${added.conversation.slice(0, 8)}（役割 ${added.role}）を足し、発言が往復した`;
    }
    if (Date.now() > until) throw new Error(`足した会話 ${added ? 'あり' : '無し'}、依頼 ${asked.length} 件、返事 ${replied.length} 件`);
    await sleep(2_000);
  }
};

/** その会話の最初のターンが終わり、合言葉を答えるまで待つ。 */
const answered = async (s, id) => {
  await s.waitFor('次の会話のターンの終わり', () => failedReason(s, id) !== undefined || turnDone(s, id, 0)(), LIMIT.turn);
  if (failedReason(s, id)) throw new Error(`次の会話が failed（${failedReason(s, id)}）`);
  const items = await historyOf(s, id);
  if (items[0]?.sender?.kind !== 'app' || !JSON.stringify(items[0].parts).includes(HANDOVER_WORD)) throw new Error('次の会話の最初の発言に、引き継ぎ書の合言葉がありません');
};

/** 前の会話が止まり、発言を断り、次の会話とつながっていること。 */
const checkHandedOver = async (s, { from, to }) => {
  const all = await s.call('GET', '/api/host/conversations');
  const [prev, next] = [from, to].map((id) => all.find((c) => c.id === id));
  if (prev?.state !== 'stopped') throw new Error(`前の会話が ${prev?.state}`);
  if (next?.origin?.kind !== 'handover' || next.origin.conversation !== from) throw new Error(`origin が違います: ${JSON.stringify(next?.origin)}`);
  const refused = await send(s, from, 'x').then(() => undefined, (e) => e.message);
  if (!refused?.includes('引き継ぎ済み')) throw new Error(`前の会話への送信を断りませんでした: ${refused ?? '通った'}`);
};

const contextHandoverFlow = async (s, ctx) => {
  const c = await startConversation(s, 'default');
  await turn(s, c.id, PROMPTS.handoverSeed);
  const first = await s.call('POST', `/api/host/conversations/${c.id}/handover`, {});
  if (!first.note?.includes(HANDOVER_WORD)) throw new Error(`会話が書いた引き継ぎ書に合言葉がありません: ${first.note ?? '（引き継ぎ書なし）'}`);
  await checkHandedOver(s, first);
  await answered(s, first.to);
  await send(s, first.to, PROMPTS.handoverSelf);
  const until = Date.now() + LIMIT.turn;
  let second;
  while (!second) {
    if (Date.now() > until) throw new Error(`会話が自分で始めた引き継ぎが起きませんでした（状態 ${s.latest.get(first.to)?.state}）`);
    await sleep(1_000);
    second = (await s.call('GET', `/api/host/contexts/${c.context}`)).handovers[1];
  }
  await checkHandedOver(s, second);
  await answered(s, second.to);
  ctx.handovers = { context: c.context, ids: [first.id, second.id], from: c.id };
  return `${[c.id, first.to, second.to].map((id) => id.slice(0, 8)).join(' → ')}、引き継ぎ書 ${first.note.length} 字`;
};

const indexFiles = () => (existsSync(INDEX_DIR) ? readdirSync(INDEX_DIR) : []);

const secondServer = async (ctx) => {
  const s = await connect();
  try {
    await check('履歴: サーバーを起こし直しても履歴が出る', LIMIT.restart, async () => {
      const page = await s.call('GET', `/api/host/conversations/${ctx.c.id}/history`);
      const kinds = page.items.map((i) => i.kind);
      if (!kinds.includes('user') || !kinds.includes('assistant')) throw new Error(`履歴 ${kinds.join(', ') || '空'}`);
      return `${kinds.length} 件`;
    });
    // durun-os を開発する会話は、開発中にサーバーを起こし直しても次の送信で resume して続く必要がある。
    await check('続き: サーバーを起こし直した後の送信で、同じ id のまま resume して続きが履歴に載る', LIMIT.turn, async () => {
      const before = (await historyOf(s, ctx.c.id)).filter((i) => i.kind === 'assistant').length;
      await turn(s, ctx.c.id, PROMPTS.held);
      const after = (await historyOf(s, ctx.c.id)).filter((i) => i.kind === 'assistant').length;
      if (after <= before) throw new Error(`返事が履歴に増えません（${before} → ${after}）`);
      const listed = (await s.call('GET', '/api/host/conversations')).find((x) => x.id === ctx.c.id);
      if (!listed) throw new Error('一覧から同じ id の会話が消えました');
      return `返事 ${before} → ${after} 件`;
    });
    await check('コンテキスト: サーバーを起こし直しても、会話が開いた資料と本文が残る', LIMIT.restart, async () => {
      if (!ctx.contextDoc) throw new Error('資料を開く項目が通っていません');
      const { context, ref } = ctx.contextDoc;
      const read = await s.call('GET', `/api/host/contexts/${context}`);
      if (!read.refs.some((r) => r.id === ref)) throw new Error(`資料が残っていません: ${read.refs.map((r) => r.title).join(', ') || '無し'}`);
      const doc = await s.call('GET', `/api/host/contexts/${context}/docs/${ref}`);
      if (!doc.body.includes('会話から開いた資料')) throw new Error(`本文が違います: ${doc.body}`);
      return `資料 ${read.refs.length} 件`;
    });
    await check('会話を足す: サーバーを起こし直しても、依頼と返事の送り手が履歴に残る', LIMIT.restart, async () => {
      if (!ctx.contextPair) throw new Error('会話を足す項目が通っていません');
      const { from, to } = ctx.contextPair;
      const [asked, replied] = [await agentSaid(s, to, from), await agentSaid(s, from, to)];
      if (!asked.length || !replied.length) throw new Error(`依頼 ${asked.length} 件、返事 ${replied.length} 件`);
      return `依頼 ${asked.length} 件、返事 ${replied.length} 件`;
    });
    await check('引き継ぎ: サーバーを起こし直しても記録が残り、前の会話は断り続ける', LIMIT.restart, async () => {
      if (!ctx.handovers) throw new Error('引き継ぎの項目が通っていません');
      const { context, ids, from } = ctx.handovers;
      const kept = (await s.call('GET', `/api/host/contexts/${context}`)).handovers.map((h) => h.id);
      if (kept.join() !== ids.join()) throw new Error(`記録が違います: ${kept.join(', ') || '無し'}`);
      const can = (await s.call('GET', '/api/host/conversations')).find((x) => x.id === from)?.can.send;
      if (can === true || !can?.no.includes('引き継ぎ済み')) throw new Error(`前の会話の can.send が ${JSON.stringify(can)}`);
      return `記録 ${kept.length} 件`;
    });
    // 索引は会話ログを初めて読んだときに作る。起こし直して履歴を読んだので、ここでできているはず。
    ctx.index = indexFiles();
  } finally {
    s.stop();
  }
};

const thirdServer = async (ctx) => {
  const s = await connect();
  try {
    await check('索引: 起こし直して履歴を読むと索引ができ、次の起動でも同じ索引を使う', LIMIT.restart, async () => {
      if (!ctx.index?.length) throw new Error(`起こし直して履歴を読んだ後も ${INDEX_DIR} が空でした`);
      const page = await s.call('GET', `/api/host/conversations/${ctx.c.id}/history`);
      if (!page.items.length) throw new Error('3 回目の起動で履歴が空でした');
      const now = indexFiles();
      if (!ctx.index.every((f) => now.includes(f))) throw new Error('3 回目の起動で索引のファイルが作り直されました');
      return `${ctx.index.length} ファイル、履歴 ${page.items.length} 件`;
    });
  } finally {
    s.stop();
  }
};

/** 発言を送り、ターンが終わるまで待つ。failed なら理由で止める。 */
const turn = async (s, id, text, ms = LIMIT.turn, attachments = undefined) => {
  const m = mark(s, id);
  await send(s, id, text, attachments);
  await s.waitFor('ターンの終わり', () => failedReason(s, id) !== undefined || turnDone(s, id, m)(), ms);
  if (failedReason(s, id)) throw new Error(`会話が failed（${failedReason(s, id)}）`);
};
const historyOf = async (s, id) => (await s.call('GET', `/api/host/conversations/${id}/history`)).items;
const op = (s, id, name, body = {}) => s.call('POST', `/api/host/conversations/${id}/${name}`, body);

/** 1 色で塗った正方形の PNG。 */
const solidPng = (size, rgb) => {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [len, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from(rgb)))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
};
const answerText = async (s, id) => (await historyOf(s, id)).filter((i) => i.kind === 'assistant').at(-1)?.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? '';

/** 起動のついでに覚えたコマンド、画像と文字のファイルの添付、動いている会話のモデルの切り替え。 */
const composerFlow = async (s) => {
  const { id } = await startConversation(s, 'default');
  const files = [
    { name: 'color.png', mediaType: 'image/png', data: solidPng(64, [220, 20, 20]).toString('base64') },
    { name: '合言葉.txt', mediaType: 'text/plain', data: Buffer.from('合言葉は「白い梟」です。').toString('base64') },
  ];
  await turn(s, id, PROMPTS.attached, LIMIT.turn, files);
  const said = await answerText(s, id);
  if (!said.includes('赤') || !said.includes('白い梟')) throw new Error(`添付の中身を答えていません: ${said}`);
  const sent = (await historyOf(s, id)).find((i) => i.kind === 'user');
  if (sent?.parts.filter((p) => p.type === 'attachment').length !== 2) throw new Error(`履歴に添付の印がありません: ${JSON.stringify(sent?.parts)}`);
  const commands = await op(s, id, 'commands');
  if (!commands.some((c) => c.name === 'compact')) throw new Error(`コマンドの一覧に compact がありません（${commands.length} 件）`);
  const before = s.latest.get(id)?.model?.used;
  await op(s, id, 'set-model', { model: OTHER_MODEL });
  await turn(s, id, PROMPTS.held);
  const after = s.latest.get(id)?.model?.used;
  if (!after?.includes(OTHER_MODEL)) throw new Error(`モデルが替わっていません: ${before} → ${after}`);
  return `コマンド ${commands.length} 件、モデル ${before} → ${after}`;
};

const compactFlow = async (s, ctx) => {
  ctx.ops = await startConversation(s, 'default');
  const id = ctx.ops.id;
  await turn(s, id, PROMPTS.plain);
  const m = mark(s, id);
  await op(s, id, 'compact');
  await s.waitFor('compact のターンの終わり', () => failedReason(s, id) !== undefined || turnDone(s, id, m)(), LIMIT.compact);
  if (failedReason(s, id)) throw new Error(`会話が failed（${failedReason(s, id)}）`);
  const kinds = (await historyOf(s, id)).map((i) => i.kind);
  if (!kinds.includes('compact')) throw new Error(`履歴に compact の区切りがありません: ${kinds.join(', ')}`);
  const now = s.latest.get(id);
  if (now.claudeSessionId !== ctx.ops.claudeSessionId) throw new Error('compact で Claude Code の id が変わりました');
  return `履歴 ${kinds.length} 件、id は ${now.claudeSessionId.slice(0, 8)} のまま`;
};

const clearFlow = async (s, ctx) => {
  const id = ctx.ops.id;
  const before = s.latest.get(id)?.claudeSessionId ?? ctx.ops.claudeSessionId;
  await op(s, id, 'clear');
  await s.waitFor('新しい id', () => failedReason(s, id) !== undefined || (s.latest.get(id)?.claudeSessionId ?? before) !== before, LIMIT.clear);
  if (failedReason(s, id)) throw new Error(`会話が failed（${failedReason(s, id)}）`);
  await turn(s, id, PROMPTS.held);
  const items = await historyOf(s, id);
  const at = items.findIndex((i) => i.kind === 'clear');
  if (at < 0) throw new Error(`履歴に clear の区切りがありません: ${items.map((i) => i.kind).join(', ')}`);
  if (!items.slice(at + 1).some((i) => i.kind === 'assistant')) throw new Error('clear の後の返事が履歴にありません');
  if (!items.slice(0, at).some((i) => i.kind === 'assistant')) throw new Error('clear より前の履歴が消えました');
  return `id ${before.slice(0, 8)} → ${s.latest.get(id).claudeSessionId.slice(0, 8)}、区切りは ${at} 番目`;
};

/** スラッシュコマンドの送信がどの状態まで進むか。届いた知らせが返るか、会話ログに同じ uuid が載るかは、送信の状態に出る。 */
const commandDeliveryFlow = async (s) => {
  const { id } = await startConversation(s, 'default');
  const seen = [];
  for (const name of ['cost', 'compact', 'clear']) {
    await turn(s, id, PROMPTS.held);
    const m = mark(s, id);
    const { clientId } = await op(s, id, 'command', { name });
    // 終わりの知らせが来ないコマンドもありうるので、待ち切れなくても次の発言で確かめる。
    const ended = await s.waitFor(`/${name} の終わり`, () => failedReason(s, id) !== undefined || turnDone(s, id, m)(), LIMIT.command).then(() => true, () => false);
    if (failedReason(s, id)) throw new Error(`/${name} で会話が failed（${failedReason(s, id)}）。ここまで: ${seen.join('、')}`);
    // 次のターンの終わりに、会話ログともう一度照らされる。
    await turn(s, id, PROMPTS.held);
    await s.waitFor('recorded', () => s.deliveries.get(id)?.get(clientId)?.includes('recorded'), LIMIT.recorded).catch(() => undefined);
    seen.push(`/${name} ${(s.deliveries.get(id)?.get(clientId) ?? []).join(' → ')}${ended ? '' : '（ターンの終わりの知らせ無し）'}`);
  }
  const bad = seen.filter((x) => !x.includes('accepted') || !x.includes('recorded'));
  if (bad.length) throw new Error(`accepted か recorded にならないコマンドがあります: ${seen.join('、')}`);
  return seen.join('、');
};

const forkFlow = async (s, ctx) => {
  const id = ctx.ops.id;
  const last = (await historyOf(s, id)).filter((i) => i.kind === 'assistant').at(-1);
  if (!last) throw new Error('fork する返事がありません');
  const started = Date.now();
  const f = await op(s, id, 'fork', { at: last.id });
  const ms = Date.now() - started;
  if (f.state !== 'stopped') throw new Error(`fork した会話が stopped ではなく ${f.state}`);
  if (f.origin?.conversation !== id || f.origin?.at !== last.id) throw new Error(`origin が違います: ${JSON.stringify(f.origin)}`);
  await s.call('GET', `/api/host/resources/${encodeURIComponent(`conversation/${f.id}`)}`);
  const items = await historyOf(s, f.id);
  if (items.at(-1)?.id !== last.id) throw new Error(`fork 先の最後の項目が ${items.at(-1)?.id}（期待 ${last.id}）`);
  await turn(s, f.id, PROMPTS.held);
  ctx.fork = f;
  return `fork ${ms} ms、題名「${f.title}」、fork 先で 1 ターン話せた`;
};

const rewindFlow = async (s, ctx) => {
  const c = await startConversation(s, 'acceptEdits');
  const file = join(WORK, 'rewind.txt');
  await turn(s, c.id, PROMPTS.write1);
  await turn(s, c.id, PROMPTS.write2);
  const text = () => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '（無い）');
  if (text() !== '二') throw new Error(`2 回目の書き込みの後のファイルが「${text()}」`);
  const users = (await historyOf(s, c.id)).filter((i) => i.kind === 'user');
  const second = users.at(-1);
  if (!second) throw new Error('履歴に発言がありません');
  await op(s, c.id, 'rewind', { to: second.id, files: true, as: 'inPlace' });
  if (text() !== '一') throw new Error(`rewind の後のファイルが「${text()}」（期待「一」）`);
  if ((await historyOf(s, c.id)).some((i) => i.id === second.id)) throw new Error('戻った先の発言が履歴に残っています');
  await turn(s, c.id, PROMPTS.held);
  const after = await historyOf(s, c.id);
  if (after.some((i) => i.id === second.id)) throw new Error('続きを話した後、捨てた枝が今の枝に戻りました');
  // fork した会話で、写してきた発言（分かれ目の項目より前の発言）へのファイルの rewind は断る。
  if (!ctx.fork) throw new Error('fork の項目が通っていないので、fork より前の確かめができません');
  const forked = await historyOf(s, ctx.fork.id);
  const point = forked.find((i) => i.id === ctx.fork.origin.at);
  const copied = point && forked.filter((i) => i.kind === 'user' && i.seq < point.seq).at(-1);
  if (!copied) throw new Error(`fork 先の履歴に写してきた発言がありません: ${forked.map((i) => i.kind).join(', ')}`);
  const refused = await op(s, ctx.fork.id, 'rewind', { to: copied.id, files: true, as: 'inPlace' }).then(() => undefined, (e) => e.message);
  if (!refused?.includes('分岐より前')) throw new Error(`fork より前へのファイルの rewind を断りませんでした: ${refused ?? '通った'}`);
  return `ファイルは「二」→「一」、続きの後の履歴 ${after.length} 件。fork より前は「${refused.split(': ').at(-1)}」で断った`;
};

const opsServer = async (ctx) => {
  const s = await connect();
  try {
    await check('送信欄: 画像と文字のファイルの中身を答え、コマンドの一覧を覚え、モデルを途中で替えられる', LIMIT.turn * 2, () => composerFlow(s));
    await check('compact: 圧縮のターンが終わり、履歴に区切りが入り、id は変わらない', LIMIT.compact, () => compactFlow(s, ctx));
    await check('clear: 同じ会話に新しい id が連なり、履歴は区切りを挟んで前後が読める', LIMIT.clear, () => clearFlow(s, ctx));
    await check('コマンドの送信の状態: /cost・/compact・/clear の送信も accepted と recorded になる', LIMIT.commands, () => commandDeliveryFlow(s));
    await check('fork: 起動せずに stopped の会話ができ、分かれ目が最後の項目で、fork 先で話せる', LIMIT.turn, () => forkFlow(s, ctx));
    await check('rewind: その場でファイルと会話を発言の前に戻し、続きは戻った先から。fork より前へのファイルの rewind は断る', LIMIT.rewind, () => rewindFlow(s, ctx));
  } finally {
    s.stop();
  }
};

console.log(`作業場 ${WORK}（モデル ${MODEL}、ポート ${PORT}）`);
try {
  const ctx = await firstServer();
  await secondServer(ctx);
  await thirdServer(ctx);
  await opsServer(ctx);
} catch (e) {
  results.push({ name: '準備', ok: false, detail: e.message });
  console.log(`通らなかった 準備: ${e.message}`);
} finally {
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nまとめ: ${results.length - failed.length} / ${results.length} 項目が通った`);
for (const r of failed) console.log(`  通らなかった: ${r.name} ${r.detail}`);
process.exitCode ||= failed.length ? 1 : 0;
process.exit();
