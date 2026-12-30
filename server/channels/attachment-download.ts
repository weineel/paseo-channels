import { basename } from 'node:path';
import type { MessageAttachment } from '../../shared/channel.ts';
import { ActionError } from '../errors.ts';

const maxFileBytes = 20 * 1024 * 1024;

export function attachmentType(mime?: string, name?: string): MessageAttachment['type'] {
  return /^image\/(png|jpeg|gif|webp)$/i.test(mime ?? '') || /\.(png|jpe?g|gif|webp)$/i.test(name ?? '')
    ? 'image' : 'file';
}

function imageFormat(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if (bytes.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
}

export async function readAttachmentBytes(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxFileBytes) throw new ActionError('超过单个附件 20 MiB 的限制，请拆分发送。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function attachmentContent(file: MessageAttachment, bytes: Buffer, contentType?: string) {
  if (file.type === 'image') {
    const format = imageFormat(bytes);
    if (!format) throw new ActionError('无法识别图片格式。');
    return { bytes, fileName: 'image.' + format, mimeType: 'image/' + format };
  }
  const name = typeof file.name === 'string' ? basename(file.name.replaceAll('\\', '/')).replace(/[\x00-\x1f]/g, '') : '';
  const mimeType = contentType?.split(';')[0] || 'application/octet-stream';
  return { bytes, fileName: name && !/^\.+$/.test(name) ? name : 'attachment', mimeType };
}

export async function fetchAttachment(fetcher: typeof fetch, url: string | undefined, file: MessageAttachment, signal: AbortSignal) {
  if (!url) throw new ActionError('附件下载地址无效。');
  try {
    const response = await fetcher(url, {
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new ActionError('附件不可用或已过期，请重新发送。');
    }
    const bytes = await readAttachmentBytes(response.body);
    return attachmentContent(file, bytes, response.headers.get('content-type') ?? undefined);
  } catch (error) {
    if (error instanceof ActionError) throw error;
    // Fetch and stream errors can contain signed URLs or the Telegram bot token.
    throw new ActionError('文件传输失败，请稍后重试。');
  }
}
