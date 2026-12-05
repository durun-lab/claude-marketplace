// SSE の本文を読み、空行で区切った 1 件ずつの data を渡す。コメント行（keepalive）は無視する。
export const readSse = async (body: AsyncIterable<unknown>, onData: (data: string) => void): Promise<void> => {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += decoder.decode(chunk as Uint8Array, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const data = buf
        .slice(0, i)
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n');
      buf = buf.slice(i + 2);
      if (data) onData(data);
    }
  }
};
