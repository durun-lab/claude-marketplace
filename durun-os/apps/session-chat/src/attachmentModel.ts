// 添付できるかの判断と、送る形への変換。描画から分けて、素の TS で持つ。
import type { Attachment } from '@durun-os/sdk';

const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const PDF = 'application/pdf';
const MB = 1024 * 1024;
const KB = 1024;

/** 画像 1 枚の上限。API の上限は base64 で 10MB なので、中身ではその 4 分の 3。 */
const IMAGE_MAX = 7.5 * MB;
/** 文字だけのファイルの上限。大きなファイルは、パスを書いて Claude に要る所だけ読ませるほうがよい。 */
const TEXT_MAX = 256 * KB;
/** 1 つの発言に添える中身の合計の上限。 */
export const TOTAL_MAX = 20 * MB;

export type Refusal = { no: string };
/** ブラウザの File のうち、判断に使う分。 */
export type PickedFile = { name: string; type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> };

/** base64 の長さから中身の大きさを出す。 */
export const sizeOf = (a: Attachment): number => Math.floor((a.data.length * 3) / 4) - (a.data.endsWith('==') ? 2 : a.data.endsWith('=') ? 1 : 0);

const CHUNK = 0x8000;
const base64Of = (bytes: Uint8Array): string => {
  let s = '';
  // 引数の数に上限があるので、区切って文字にする。
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
};

/** 種類の名前は OS の登録に左右されるので、画像と PDF のほかは中身が UTF-8 の文字だけかで決める。 */
const isText = (bytes: Uint8Array): boolean => {
  try {
    return !new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\0');
  } catch {
    return false;
  }
};

/** ファイルを読み、送る形にする。添付できなければ理由を返す。used は、もう添えてある分の合計。 */
export const toAttachment = async (f: PickedFile, used: number): Promise<Attachment | Refusal> => {
  if (f.size === 0) return { no: `${f.name} は空のファイルか、フォルダです` };
  if (used + f.size > TOTAL_MAX) return { no: `${f.name} を足すと、添付の合計が ${TOTAL_MAX / MB}MB を超えます` };
  const known = IMAGE_TYPES.includes(f.type) || f.type === PDF;
  if (IMAGE_TYPES.includes(f.type) && f.size > IMAGE_MAX) return { no: `${f.name} は大きすぎます。画像は ${IMAGE_MAX / MB}MB までです` };
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (!known && !isText(bytes)) return { no: `${f.name} は添付できません。画像（PNG・JPEG・GIF・WebP）、PDF、UTF-8 の文字だけのファイルを添付できます` };
  if (!known && f.size > TEXT_MAX) return { no: `${f.name} は大きすぎます。文字だけのファイルは ${TEXT_MAX / KB}KB までなので、本文にパスを書いて読ませてください` };
  return { name: f.name, mediaType: known ? f.type : 'text/plain', data: base64Of(bytes) };
};

export const isImage = (a: { mediaType: string }): boolean => a.mediaType.startsWith('image/');

/** 履歴と待ちの列に出す名前。画像の名前は会話ログに残らないので、種類で呼ぶ。 */
export const attachmentLabel = (a: { mediaType: string; name?: string }): string => a.name ?? (isImage(a) ? '画像' : 'ファイル');
