import { createHash } from 'node:crypto';
import type { Credentials, Delivery } from '../../shared/channel.ts';
import { connectionErrorCode, type ConnectionError } from '../../shared/model.ts';

export function credential(credentials: Credentials, key: string): string {
  const value = credentials[key]?.trim();
  if (!value) throw new Error(`缺少 ${key}`);
  return value;
}

// SDK and HTTP errors may embed credentials in messages, headers and URLs.
export function diagnosticCodes(error: unknown): ConnectionError['codes'] {
  const failure = error as {
    code?: unknown;
    status?: unknown;
    cause?: { code?: unknown };
    response?: { status?: unknown; data?: { code?: unknown } };
  } | null;
  const systemCode = typeof failure?.code === 'string' ? failure.code : failure?.cause?.code;
  const platformCode = typeof failure?.code === 'number' ? failure.code : undefined;
  const codes = new Set<ConnectionError['codes'][number]>();
  for (const value of [
    systemCode,
    failure?.response?.status ?? failure?.status,
    failure?.response?.data?.code,
    platformCode,
  ]) {
    const result = connectionErrorCode.safeParse(value);
    if (result.success) codes.add(result.data);
  }
  return [...codes];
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
