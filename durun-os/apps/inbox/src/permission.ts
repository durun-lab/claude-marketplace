// 要対応の行から答えられる許可の確認。要点を取り出せるツールだけを扱い、ほかは会話の葉で答える。
import type { Conversation, Pending } from '@durun-os/sdk';
import { permissionPoint, type PermissionText } from '@durun-os/sdk/permission';

/** no は今は答えられない理由。 */
export type Ask = PermissionText & { id: string; tool: string; no?: string };

const isPermission = (p: Pending): p is Extract<Pending, { kind: 'permission' }> => p.kind === 'permission';

/** その会話の許可の確認のうち、要対応で答えられるもの。 */
export const asksOf = (c: Conversation | undefined): Ask[] => {
  if (!c) return [];
  const can = c.can.answer;
  return c.pending.filter(isPermission).flatMap((p) => {
    const text = permissionPoint(p.tool, p.input);
    return text ? [{ id: p.id, tool: p.tool, ...text, ...(can === true ? {} : { no: can.no }) }] : [];
  });
};
