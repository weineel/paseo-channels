import { createHash } from 'node:crypto';
import type { Credentials, Delivery } from '../../shared/channel.ts';

export function credential(credentials: Credentials, key: string): string {
  const value = credentials[key]?.trim();
  if (!value) throw new Error(`缺少 ${key}`);
  return value;
}

// Keep UTF-16 code-unit limits without splitting a surrogate pair.
export function* textChunks(text: string, maxLength: number, progress?: Delivery) {
  let start = 0;
  let index = 0;
  while (start < text.length) {
    let end = Math.min(start + maxLength, text.length);
    if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff)
      end--;
    if (index >= (progress?.sent ?? 0)) {
      progress?.assertCurrent?.();
      yield { text: text.slice(start, end), index };
      progress?.confirm(index + 1);
    }
    index++;
    start = end;
  }
}

export function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24);
}
export function replyBatch(text: string, delivery?: Delivery): string {
  return digest(delivery?.stage && delivery.stage !== 'answer' ? delivery.stage + '\0' + text : text);
}

export function replyKey(messageId: string, batch: string, index: number): string {
  return digest(JSON.stringify([messageId, batch, index]));
}
