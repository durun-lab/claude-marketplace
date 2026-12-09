// Claude が PR のタイトルと本文を書き換えるときに、人間が GitHub 上で足した変更を上書きさせない。
// 組み込みの Write と同じく、読んでいない PR と、読んだ後に変わった PR への書き込みを断る。
import { forgetCached } from './cache.ts';
import { gh as realGh } from './integrations.ts';

type Gh = (args: string[], input?: string, cwd?: string) => Promise<string>;
type Result = { text: string; isError?: boolean };
type PrText = { url: string; title: string; body: string };

/** セッションが最後に読んだ、または書いたタイトルと本文。サーバーを起動し直すと忘れるので、読み直しを求めることになる。 */
const seen = new Map<string, PrText>();
const key = (sessionId: string, url: string): string => `${sessionId}\n${url}`;

/** ref は PR の URL か番号。番号は cwd のリポジトリで探す。 */
const live = async (gh: Gh, ref: string, cwd?: string): Promise<PrText> => JSON.parse(await gh(['pr', 'view', ref, '--json', 'url,title,body'], undefined, cwd)) as PrText;

export const readPr = async (sessionId: string, ref: string, cwd?: string, gh: Gh = realGh): Promise<Result> => {
  const pr = await live(gh, ref, cwd);
  seen.set(key(sessionId, pr.url), pr);
  return { text: `${pr.url}\nタイトル: ${pr.title}\n\n${pr.body}` };
};

/** gh の --attach。画像や動画を GitHub に上げ、本文の `![alt](./a.png)` の参照を上げた先に直す。参照の無いものは本文の末尾に足す。 */
const attachArgs = (attach: string[] = []): string[] => attach.flatMap((a) => ['--attach', a]);

/** title と body は、省いたほうを変えない。attach のパスは cwd から読む。 */
export const writePr = async (sessionId: string, ref: string, next: { title?: string; body?: string; attach?: string[] }, cwd?: string, gh: Gh = realGh): Promise<Result> => {
  const pr = await live(gh, ref, cwd);
  const k = key(sessionId, pr.url);
  const last = seen.get(k);
  if (!last) return { text: `${pr.url} をまだ読んでいません。read_pr で読んでから、いまのタイトルと本文に変更を当てて書いてください。`, isError: true };
  if (last.title !== pr.title || last.body !== pr.body) return { text: `${pr.url} は、読んだ後に GitHub 上で変わっています。read_pr で読み直し、いまのタイトルと本文に変更を当て直してください。`, isError: true };
  // GitHub には条件付きの更新が無いので、ここから書き終えるまでの間に入った変更は防げない。
  await gh(['pr', 'edit', pr.url, ...(next.title === undefined ? [] : ['--title', next.title]), ...(next.body === undefined ? [] : ['--body-file', '-']), ...attachArgs(next.attach)], next.body, cwd);
  forgetCached(`pr-v2:${pr.url}`);
  // GitHub が改行などを直して保存することがあるので、渡した値ではなく、保存された値を覚える。
  seen.set(k, await live(gh, pr.url));
  return { text: `${pr.url} を書き換えました。` };
};

/**
 * PR を作り、作ったタイトルと本文を読んだものとして覚える。作った直後に write_pr で直せるように。
 * head を省くと、cwd の今のブランチから作る。gh pr create は作った PR の URL を最後の行に出す。
 */
export const createPr = async (sessionId: string, args: { title: string; body: string; base?: string; head?: string; draft?: boolean; attach?: string[] }, cwd?: string, gh: Gh = realGh): Promise<Result & { url?: string }> => {
  const out = await gh(['pr', 'create', '--title', args.title, '--body-file', '-', ...(args.base ? ['--base', args.base] : []), ...(args.head ? ['--head', args.head] : []), ...(args.draft ? ['--draft'] : []), ...attachArgs(args.attach)], args.body, cwd);
  const url = out.trim().split('\n').at(-1) ?? '';
  seen.set(key(sessionId, url), await live(gh, url));
  return { text: `${url} を作りました。`, url };
};
