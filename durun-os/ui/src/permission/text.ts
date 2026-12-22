// 許可の確認で、何を許すのかを人間に読ませる文。要点は 1 行に、入力の全部は広げた所に出す。
import { visibleText } from '../text.ts';

/** line は行に出す要点、detail は広げた所に出す入力の全部。bodyLines は書き込む中身の行数で、中身の無いツールには付けない。 */
export type PermissionText = { line: string; detail: string; bodyLines?: number };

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

/** 要点のほかの値も許すことを変えるので、広げた所には全部を出す。first は先に並べる項目。 */
const detailOf = (fields: Record<string, unknown>, first: readonly string[] = []): string => {
  const names = [...first.filter((k) => k in fields), ...Object.keys(fields).filter((k) => !first.includes(k))];
  return visibleText(names.map((k) => `${k}: ${textOf(fields[k])}`).join('\n'));
};

/** 要点を取り出せるツールの文。取り出せなければ undefined。 */
export const permissionPoint = (tool: string, input: unknown): PermissionText | undefined => {
  const keys = Object.hasOwn(POINTS, tool) ? (POINTS[tool] ?? []) : [];
  const fields = fieldsOf(input);
  const points = keys.map((k) => fields[k]);
  const [first] = points;
  if (typeof first !== 'string' || !first.trim()) return undefined;
  const line = oneLine(points.filter((p): p is string => typeof p === 'string').join('  '));
  const detail = detailOf(fields, keys);
  const bodyLines = bodyLinesOf(tool, fields);
  return { line: fields.dangerouslyDisableSandbox === true ? `（サンドボックスの外）${line}` : line, detail, ...(bodyLines === undefined ? {} : { bodyLines }) };
};

const NO_INPUT = '入力なし';

/** どのツールにも付ける文。要点を取り出せないツールは入力の全部を 1 行にし、収まらなければ省略として広げさせる。 */
export const permissionText = (tool: string, input: unknown): PermissionText => {
  const point = permissionPoint(tool, input);
  if (point) return point;
  const fields = fieldsOf(input);
  const plain = Array.isArray(input) || fields !== input;
  if (input === undefined || input === null || (!plain && Object.keys(fields).length === 0)) return { line: NO_INPUT, detail: NO_INPUT };
  const bodyLines = bodyLinesOf(tool, fields);
  return { line: visibleText(JSON.stringify(input)), detail: plain ? visibleText(textOf(input)) : detailOf(fields), ...(bodyLines === undefined ? {} : { bodyLines }) };
};
