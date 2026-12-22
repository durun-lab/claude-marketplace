// 送信の添付を、Claude Code に流す content block に写す。流す前の履歴の項目も同じ block から作り、返ってきた発言と形を揃える。
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Attachment, Part } from '@durun-os/sdk/sessions';
import { type Block, partsOf } from './transcript/lines.ts';

type Content = SDKUserMessage['message']['content'];
type ContentBlock = Exclude<Content, string>[number];

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];
const isImage = (t: string): t is ImageType => (IMAGE_TYPES as readonly string[]).includes(t);
const PDF = 'application/pdf';
const TEXT = 'text/plain';

/** Claude が読める種類か。画像、PDF、文字だけのファイル（text/plain）を受ける。 */
export const isAttachable = (mediaType: string): boolean => isImage(mediaType) || mediaType === PDF || mediaType === TEXT;

const blockOf = (a: Attachment): ContentBlock => {
  if (isImage(a.mediaType)) return { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } };
  if (a.mediaType === PDF) return { type: 'document', title: a.name, source: { type: 'base64', media_type: PDF, data: a.data } };
  return { type: 'document', title: a.name, source: { type: 'text', media_type: TEXT, data: Buffer.from(a.data, 'base64').toString('utf8') } };
};

/** 添付を先、本文を最後に置く（Messages API の画像の手引きが勧める順）。空の本文は API が断るので置かない。 */
export const contentOf = (text: string, attachments: Attachment[] = []): Content => (attachments.length ? [...attachments.map(blockOf), ...(text.trim() ? [{ type: 'text' as const, text }] : [])] : text);

export const sentParts = (text: string, attachments: Attachment[] = []): Part[] => partsOf(contentOf(text, attachments) as string | Block[]);
