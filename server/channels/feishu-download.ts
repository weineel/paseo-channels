import type { IncomingMessage } from 'node:http';
import { basename } from 'node:path';
import type { Client } from '@larksuiteoapi/node-sdk';
import type { FeishuAttachment } from '../../shared/channel.ts';
import { ActionError } from '../errors.ts';

const maxFileBytes = 20 * 1024 * 1024;

function imageFormat(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if (bytes.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
}

export async function downloadAttachment(client: Client, id: string, file: FeishuAttachment, signal?: AbortSignal) {
  if (!/^[\w-]+$/.test(id) || typeof file.key !== 'string' || !/^[\w-]+$/.test(file.key))
    throw new ActionError('附件标识无效。');
  const timeout = AbortSignal.timeout(30_000);
  // Use the SDK request API so cancellation and the deadline also cover streaming.
  let status: number | undefined;
  const stream = await client.request<IncomingMessage>({
    method: 'GET', url: `/open-apis/im/v1/messages/${id}/resources/${file.key}`,
    params: { type: file.type }, responseType: 'stream', maxRedirects: 0,
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    // A decompressed Axios stream no longer carries the HTTP status.
    validateStatus: code => { status = code; return true; },
  });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxFileBytes) throw new ActionError('超过单个附件 20 MiB 的限制，请拆分发送。');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  status ??= stream.statusCode;
  if (status !== 200) {
    let code;
    try { code = JSON.parse(bytes.toString()).code; } catch { /* Non-JSON gateway error. */ }
    if (code === 234038) throw new ActionError('飞书保密设置禁止下载。');
    if (code === 230110) throw new ActionError('原消息已撤回或删除。');
    if (code === 99991672 || status === 403) throw new ActionError('飞书应用缺少下载权限。');
    throw new ActionError('飞书下载失败。');
  }
  if (file.type === 'image') {
    const format = imageFormat(bytes);
    if (!format) throw new ActionError('无法识别图片格式。');
    return { bytes, fileName: 'image.' + format, mimeType: 'image/' + format };
  }
  const name = typeof file.name === 'string' ? basename(file.name.replaceAll('\\', '/')).replace(/[\x00-\x1f]/g, '') : '';
  const mimeType = stream.headers?.['content-type']?.split(';')[0] || 'application/octet-stream';
  return { bytes, fileName: name && !/^\.+$/.test(name) ? name : 'attachment', mimeType };
}
