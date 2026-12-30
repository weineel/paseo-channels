import { ActionError } from './errors.ts';
import type { AttachmentContent, FeishuAttachment, Transport } from '../shared/channel.ts';
import type { PaseoHost, UploadedFile } from './paseo.ts';

export type AttachmentHost = Partial<Pick<PaseoHost, 'uploadAttachment'>>;
export interface AttachmentRef extends FeishuAttachment {
  messageId: string;
  label: string;
}
export interface SavedAttachment {
  resource: string;
  label: string;
  file: UploadedFile;
}

export async function transferAttachments(
  refs: AttachmentRef[], transport: Transport, host: AttachmentHost, check: () => void,
  existing: SavedAttachment[] = [], signal?: AbortSignal,
) {
  const files: SavedAttachment[] = [];
  const notices: string[] = [];
  const overLimit = { files, notices: ['每次请求最多 10 个附件、合计 50 MiB，请拆分发送。'] };
  const unique = new Map(refs.map(ref => [JSON.stringify([ref.messageId, ref.key]), ref]));
  for (const entry of existing) unique.delete(entry.resource);
  if (unique.size + existing.length > 10) return overLimit;
  let total = existing.reduce((sum, entry) => sum + entry.file.size, 0);
  const pending: { resource: string; ref: AttachmentRef; content: AttachmentContent }[] = [];
  for (const [resource, ref] of unique) {
    check();
    try {
      const content = await transport.downloadAttachment!(ref.messageId, ref, signal);
      total += content.bytes.byteLength;
      if (total > 50 * 1024 * 1024) return overLimit;
      pending.push({ resource, ref, content });
    } catch (error) {
      notices.push(ref.label + '下载失败。' + (error instanceof ActionError ? error.publicMessage : '请稍后重试。'));
    }
  }
  for (const { resource, ref, content } of pending) {
    check();
    try {
      const file = await host.uploadAttachment!(content);
      if (ref.type === 'image') file.role = 'image';
      files.push({ resource, label: ref.label, file });
    } catch {
      notices.push(ref.label + '上传至 Paseo 失败。');
    }
  }
  return { files, notices };
}
