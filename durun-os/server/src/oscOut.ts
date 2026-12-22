// OSC の送り返し。割り当てた入力と同じアドレスへ、コマンドの状態を 0〜1 の float で送る。変わった分だけを送り、送り先が替わったら全部を送り直す。
import dgram from 'node:dgram';

const ALIGN = 4;
const FLOAT_BYTES = 4;
const MAX_PORT = 65535;
const LOOPBACK = ['127.0.0.1', 'localhost'];

export type OscTarget = { host: string; port: number };
export type OscState = { address: string; value: number };

/** 0 で終わり、4 バイト境界まで 0 で埋めた文字列（OSC 1.0）。 */
const oscString = (s: string): Buffer => {
  const text = Buffer.from(s, 'utf8');
  return Buffer.concat([text, Buffer.alloc(ALIGN - (text.length % ALIGN))]);
};

export const encodeOsc = ({ address, value }: OscState): Buffer => {
  const f = Buffer.alloc(FLOAT_BYTES);
  f.writeFloatBE(value);
  return Buffer.concat([oscString(address), oscString(',f'), f]);
};

/** 「ホスト:ポート」を読む。空か読めない形なら undefined で、送らない。 */
export const parseTarget = (v: unknown): OscTarget | undefined => {
  const m = typeof v === 'string' ? /^([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/.exec(v.trim()) : null;
  const port = Number(m?.[2]);
  return m?.[1] && port > 0 && port <= MAX_PORT ? { host: m[1], port } : undefined;
};

/** ホストが送る本文 { to, states } を読む。形の違う行は捨てる。 */
export const parseOscStates = (body: unknown): { to: OscTarget | undefined; states: OscState[] } => {
  const b = body as { to?: unknown; states?: unknown } | undefined;
  const rows = Array.isArray(b?.states) ? (b.states as Partial<OscState>[]) : [];
  return { to: parseTarget(b?.to), states: rows.flatMap((r) => (typeof r?.address === 'string' && r.address.startsWith('/') && Number.isFinite(r.value) ? [{ address: r.address, value: r.value as number }] : [])) };
};

type Options = {
  /** 自分が待っているポート。自分へ送ると、送った状態が入力として戻ってコマンドを呼び続けるので断る。 */
  ownPort: () => number;
  onError: (e: Error) => void;
};

export const createOscSender = (opts: Options) => {
  let socket: dgram.Socket | undefined;
  let target = '';
  const sent = new Map<string, number>();

  const close = (): void => {
    socket?.close();
    socket = undefined;
    sent.clear();
    target = '';
  };

  return {
    set: ({ to, states }: ReturnType<typeof parseOscStates>): void => {
      if (!to || (LOOPBACK.includes(to.host.toLowerCase()) && to.port === opts.ownPort())) return close();
      const next = `${to.host}:${to.port}`;
      if (next !== target) sent.clear();
      target = next;
      if (!socket) {
        const s = dgram.createSocket('udp4');
        s.on('error', opts.onError);
        s.unref();
        socket = s;
      }
      for (const s of states) {
        if (sent.get(s.address) === s.value) continue;
        sent.set(s.address, s.value);
        socket.send(encodeOsc(s), to.port, to.host, (e) => {
          if (!e) return;
          // 届けられなかった値は、次に状態が届いたときに送り直す。
          sent.delete(s.address);
          opts.onError(e);
        });
      }
      // 割り当てから消えたアドレスは忘れ、戻ったときに送り直す。
      const alive = new Set(states.map((s) => s.address));
      for (const a of sent.keys()) if (!alive.has(a)) sent.delete(a);
    },
    close,
  };
};
