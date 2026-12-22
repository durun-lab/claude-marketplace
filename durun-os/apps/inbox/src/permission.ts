// 許可の確認で、何を許すのかを行に出す文。要点を取り出せるツールだけを扱い、ほかは会話の葉で答える。
import type { Conversation, Pending } from '@durun-os/sdk';
import { visibleText } from '@durun-os/sdk/text';

/** line は行に出す要点、detail は広げた所に出す入力の全部。bodyLines は書き込む中身の行数で、中身の無いツールには付けない。 */
type Described = { line: string; detail: string; bodyLines?: number };
/** no は今は答えられない理由。 */
export type Ask = Described & { id: string; tool: string; no?: string };

/** 値の順に要点にする。先頭の値が無い入力は、要点を出せないものとして扱う。 */
const POINTS: Record<string, readonly string[]> = {
  Bash: ['command'],
  PowerShell: ['command'],
  Read: ['file_path'],
  Write: ['file_path'],
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  NotebookEdit: ['notebook_path'],
  WebFetch: ['url'],
  WebSearch: ['query'],
  Glob: ['pattern', 'path'],
  Grep: ['pattern', 'path'],
};

/** ファイルを書き換えるツール。中身が空でも、消すことになるので読ませる。 */
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** 書き込む中身を持つ項目。 */
const BODIES = ['content', 'new_string', 'new_source', 'edits'];

/** 改行を空白にすると別の 1 つのコマンドに読めるので、改行の印を残す。 */
const oneLine = (s: string): string => visibleText(s).trim().replace(/\s*\n\s*/g, ' ⏎ ');

const fieldsOf = (input: unknown): Record<string, unknown> => (typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {});

const textOf = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

const lineCount = (v: unknown): number => {
  if (Array.isArray(v)) return v.reduce((n: number, e) => n + lineCount(fieldsOf(e).new_string), 0);
  return typeof v === 'string' && v !== '' ? visibleText(v).replace(/\n$/, '').split('\n').length : 0;
};

/** 書き込む中身の行数。中身を持たないツールなら undefined。 */
const bodyLinesOf = (tool: string, fields: Record<string, unknown>): number | undefined =>
  WRITERS.has(tool) || BODIES.some((k) => k in fields) ? BODIES.reduce((n, k) => n + lineCount(fields[k]), 0) : undefined;

export const describe = (tool: string, input: unknown): Described | undefined => {
  const keys = Object.hasOwn(POINTS, tool) ? (POINTS[tool] ?? []) : [];
  const fields = fieldsOf(input);
  const points = keys.map((k) => fields[k]);
  const [first] = points;
  if (typeof first !== 'string' || !first.trim()) return undefined;
  const line = oneLine(points.filter((p): p is string => typeof p === 'string').join('  '));
  // 要点のほかの値も許すことを変えるので、広げた所には全部を出す。
  const names = [...keys.filter((k) => k in fields), ...Object.keys(fields).filter((k) => !keys.includes(k))];
  const detail = visibleText(names.map((k) => `${k}: ${textOf(fields[k])}`).join('\n'));
  const bodyLines = bodyLinesOf(tool, fields);
  return { line: fields.dangerouslyDisableSandbox === true ? `（サンドボックスの外）${line}` : line, detail, ...(bodyLines === undefined ? {} : { bodyLines }) };
};

const isPermission = (p: Pending): p is Extract<Pending, { kind: 'permission' }> => p.kind === 'permission';

/** その会話の許可の確認のうち、要対応で答えられるもの。 */
export const asksOf = (c: Conversation | undefined): Ask[] => {
  if (!c) return [];
  const can = c.can.answer;
  return c.pending.filter(isPermission).flatMap((p) => {
    const text = describe(p.tool, p.input);
    return text ? [{ id: p.id, tool: p.tool, ...text, ...(can === true ? {} : { no: can.no }) }] : [];
  });
};
