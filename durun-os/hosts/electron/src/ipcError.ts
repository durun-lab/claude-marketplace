// Electron の invoke は「Error invoking remote method '<道>': <error.toString()>」の形で投げる。
const IPC_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error(?: \[\w+\])?(?:: |$))?/;

/** 断られた理由の文。IPC が message の頭に付ける英語の前置きを外す。 */
export const plainReason = (message: string): string => message.replace(IPC_PREFIX, '');
