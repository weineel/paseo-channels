import type { IncomingMessage } from 'node:http';
import type { Client } from '@larksuiteoapi/node-sdk';
import type { MessageAttachment } from '../../shared/channel.ts';
import { ActionError } from '../errors.ts';
import { attachmentContent, readAttachmentBytes } from './attachment-download.ts';

export async function downloadAttachment(client: Client, id: string, file: MessageAttachment, signal?: AbortSignal) {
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
  const bytes = await readAttachmentBytes(stream);
  status ??= stream.statusCode;
  if (status !== 200) {
    let code;
    try { code = JSON.parse(bytes.toString()).code; } catch { /* Non-JSON gateway error. */ }
    if (code === 234038) throw new ActionError('飞书保密设置禁止下载。');
    if (code === 230110) throw new ActionError('原消息已撤回或删除。');
    if (code === 99991672 || status === 403) throw new ActionError('飞书应用缺少下载权限。');
    throw new ActionError('飞书下载失败。');
  }
  return attachmentContent(file, bytes, stream.headers?.['content-type']);
}
