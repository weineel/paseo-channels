import { ActionError, PaseoUnavailableError } from './errors.ts';
import type { AttachmentContent, MessageAttachment, Transport } from '../shared/channel.ts';
import type { PaseoHost, UploadedFile } from './paseo.ts';

export const attachmentsDisabled = '此连接未启用「接收图片和文件」。';
export type AttachmentHost = Partial<Pick<PaseoHost, 'uploadAttachment'>>;
export interface AttachmentRef extends MessageAttachment {
  messageId: string;
  label: string;
}
export interface SavedAttachment {
  messageId: string;
  key: string;
  label: string;
  file: UploadedFile;
}

export const resourceId = ({ messageId, key }: Pick<AttachmentRef, 'messageId' | 'key'>) =>
  JSON.stringify([messageId, key]);

export async function transferAttachments(
  refs: AttachmentRef[], transport: Transport, host: AttachmentHost, enabled: () => boolean,
  existing: SavedAttachment[] = [], signal?: AbortSignal,
) {
  const files: SavedAttachment[] = [];
  const notices: string[] = [];
  const disabled = { files: [], notices: [attachmentsDisabled] };
  if (refs.length && !enabled()) return disabled;
  const overLimit = { files, notices: ['每次请求最多 10 个附件、合计 50 MiB，请拆分发送。'] };
  const unique = new Map<string, AttachmentRef>();
  for (const ref of refs) {
    const id = resourceId(ref);
    if (!unique.has(id)) unique.set(id, ref);
  }
  for (const entry of existing) unique.delete(resourceId(entry));
  if (unique.size + existing.length > 10) return overLimit;
  let total = existing.reduce((sum, entry) => sum + entry.file.size, 0);
  const pending: { ref: AttachmentRef; content: AttachmentContent }[] = [];
  for (const ref of unique.values()) {
    if (!enabled()) return disabled;
    try {
      const content = await transport.downloadAttachment!(ref.messageId, ref, signal);
      total += content.bytes.byteLength;
      if (total > 50 * 1024 * 1024) return overLimit;
      pending.push({ ref, content });
    } catch (error) {
      notices.push(ref.label + '下载失败。' + (error instanceof ActionError ? error.publicMessage : '请稍后重试。'));
    }
  }
  for (const { ref, content } of pending) {
    if (!enabled()) return disabled;
    try {
      const file = await host.uploadAttachment!(content);
      if (ref.type === 'image') file.role = 'image';
      files.push({ messageId: ref.messageId, key: ref.key, label: ref.label, file });
    } catch (error) {
      if (error instanceof PaseoUnavailableError) throw error;
      notices.push(ref.label + '上传至 Paseo 失败。');
    }
  }
  return files.length && !enabled() ? disabled : { files, notices };
}
