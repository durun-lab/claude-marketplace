// URL から画像を取る。取るのはメインだけにして、画面（CSP で外へ出さない）は外のサーバーへ触れない。
import { IMAGE_TYPES } from '@durun-os/system/settings';

/** 取得を待つ上限（ミリ秒）。応答しないサーバーで設定の画面を止めない。 */
const TIMEOUT_MS = 15_000;

export type FetchedImage = { type: string; bytes: Uint8Array };

/** https の画像だけを、種類と大きさの上限に収まるときに返す。守れない URL・応答は undefined。 */
export const fetchImage = async (url: string, maxBytes: number, fetchFn: typeof fetch = fetch): Promise<FetchedImage | undefined> => {
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') return undefined;
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    // 転送先が https でなければ受けない。
    if (!res.ok || !res.body || (res.url && !res.url.startsWith('https:'))) return undefined;
    const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!(type in IMAGE_TYPES) || Number(res.headers.get('content-length') ?? 0) > maxBytes) return undefined;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > maxBytes) return undefined;
      chunks.push(chunk);
    }
    return { type, bytes: Buffer.concat(chunks) };
  } catch {
    return undefined;
  }
};
