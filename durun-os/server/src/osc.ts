// OSC 1.0 の受信。UDP で受けて、メッセージとバンドルを読み、アドレスと値（0〜1 を想定）を渡す。送り返しは作らない。
// 対応する型は i（int32）、f（float32）、s（文字列）、T、F。仕様: https://opensoundcontrol.stanford.edu/spec-1_0.html
import dgram from 'node:dgram';

export type OscMessage = { address: string; args: (number | string | boolean)[] };

const BUNDLE_TAG = '#bundle';
const ALIGN = 4;
const TIMETAG_BYTES = 8;
const MAX_DEPTH = 8;

const pad = (n: number): number => Math.ceil(n / ALIGN) * ALIGN;

/** 4 バイト境界まで 0 で埋めた文字列を読む。 */
const readString = (buf: Buffer, at: number): { text: string; next: number } => {
  const end = buf.indexOf(0, at);
  if (end < 0) throw new Error('文字列が終わりません');
  const next = at + pad(end - at + 1);
  if (next > buf.length) throw new Error('文字列の埋めが足りません');
  return { text: buf.toString('utf8', at, end), next };
};

const readMessage = (buf: Buffer): OscMessage => {
  const addr = readString(buf, 0);
  if (!addr.text.startsWith('/')) throw new Error('アドレスは / で始まります');
  // タイプタグが無い古い送り手は、引数なしのメッセージとして扱う。
  if (addr.next >= buf.length) return { address: addr.text, args: [] };
  const tags = readString(buf, addr.next);
  if (!tags.text.startsWith(',')) throw new Error('タイプタグがありません');
  const args: OscMessage['args'] = [];
  let at = tags.next;
  for (const t of tags.text.slice(1)) {
    if (t === 'T') args.push(true);
    else if (t === 'F') args.push(false);
    else if (t === 'i' || t === 'f') {
      if (at + 4 > buf.length) throw new Error('数値が足りません');
      args.push(t === 'i' ? buf.readInt32BE(at) : buf.readFloatBE(at));
      at += 4;
    } else if (t === 's') {
      const s = readString(buf, at);
      args.push(s.text);
      at = s.next;
    } else throw new Error(`未対応の型 ${t}`);
  }
  return { address: addr.text, args };
};

/** メッセージかバンドルを読んで、入れ子のバンドルも含めた全メッセージを返す。壊れていれば空。 */
export const parseOsc = (buf: Buffer, depth = 0): OscMessage[] => {
  try {
    if (buf.length === 0 || buf.length % ALIGN !== 0) return [];
    if (buf.toString('utf8', 0, BUNDLE_TAG.length) !== BUNDLE_TAG) return [readMessage(buf)];
    if (depth >= MAX_DEPTH) return [];
    const out: OscMessage[] = [];
    let at = pad(BUNDLE_TAG.length + 1) + TIMETAG_BYTES;
    while (at + 4 <= buf.length) {
      const size = buf.readInt32BE(at);
      at += 4;
      if (size < 0 || at + size > buf.length) return out;
      out.push(...parseOsc(buf.subarray(at, at + size), depth + 1));
      at += size;
    }
    return out;
  } catch {
    return [];
  }
};

/** 割り当て表へ渡す値。最初の引数が数値ならそれ、T は 1、F は 0、数字の文字列は数値。引数が無いときは押した印として 1。 */
export const oscValue = (m: OscMessage): number | undefined => {
  const a = m.args[0];
  if (a === undefined) return 1;
  if (typeof a === 'boolean') return a ? 1 : 0;
  const n = typeof a === 'number' ? a : Number(a);
  return Number.isFinite(n) ? n : undefined;
};

type Options = { onInput: (address: string, value: number) => void; onError: (e: Error) => void };

/** 受信口。port を渡すと開き直し、0 なら閉じる（既定は無効）。 */
export const createOscReceiver = (opts: Options) => {
  let socket: dgram.Socket | undefined;
  let port = 0;

  const close = (): void => {
    socket?.close();
    socket = undefined;
  };

  return {
    /** 同じポートなら何もしない。開けなかったら onError に渡し、閉じたままにする。 */
    listen: (next: number): void => {
      if (next === port) return;
      close();
      port = next;
      if (!next) return;
      const s = dgram.createSocket('udp4');
      s.on('message', (buf) => {
        for (const m of parseOsc(buf)) {
          const value = oscValue(m);
          if (value !== undefined) opts.onInput(m.address, value);
        }
      });
      s.on('error', (e) => {
        opts.onError(e);
        s.close();
        if (socket === s) socket = undefined;
        port = 0;
      });
      // スマホの TouchOSC など別の機器から受けるので、全部のインターフェースで待つ。有効にするのは設定で人間が決めたときだけ。
      s.bind(next, '0.0.0.0');
      socket = s;
    },
    close: (): void => {
      close();
      port = 0;
    },
    port: (): number => port,
  };
};

const MAX_PORT = 65535;

/** ホストが送る本文 { port } から、受けるポートを読む。0 か不正な値は無効（0）。 */
export const parseOscPort = (body: unknown): number => {
  const p = (body as { port?: unknown } | undefined)?.port;
  return typeof p === 'number' && Number.isInteger(p) && p > 0 && p <= MAX_PORT ? p : 0;
};
