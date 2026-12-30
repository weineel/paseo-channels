import type { Client } from '@larksuiteoapi/node-sdk';
import type { MessageAttachment, HistoryMessage, HistoryQuery, HistoryResult, Incoming } from '../../shared/channel.ts';
import { ActionError } from '../errors.ts';
import { diagnosticCodes } from './common.ts';

interface Message {
  message_id?: string;
  chat_id?: string;
  thread_id?: string;
  root_id?: string;
  parent_id?: string;
  create_time?: string;
  msg_type?: string;
  deleted?: boolean;
  sender?: { id?: string; sender_type?: string };
  body?: { content?: string };
  mentions?: { key: string; name: string }[];
}

interface MessagePage {
  items?: Message[];
  has_more?: boolean;
  page_token?: string;
}

type PageResult = { page: MessagePage } | { status: 'permission' | 'unavailable' };

const messagesUrl = '/open-apis/im/v1/messages';
const requestBudgetMs = 3500;
const pageSize = 20;
const previewSize = 10;
const maxPreviewPages = 4;
const permissionCodes = new Set([403, 230002, 230006, 230013, 230027, 230050, 230073, 231203, 99991672]);

function failure(error: unknown): PageResult {
  return {
    status: diagnosticCodes(error).some((code) => typeof code === 'number' && permissionCodes.has(code))
      ? 'permission' : 'unavailable',
  };
}

async function request(
  client: Client,
  signal: AbortSignal,
  url: string,
  params?: Record<string, string | number>,
): Promise<PageResult> {
  if (signal.aborted) return { status: 'unavailable' };
  let stop: () => void = () => {};
  const deadline = new Promise<PageResult>((resolve) => {
    stop = () => resolve({ status: 'unavailable' });
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    const api = client.request<{ code: number; data?: MessagePage }>({
      method: 'GET', url, params, timeout: requestBudgetMs, signal,
    }).then((result): PageResult => {
      if (result.code !== 0) return failure(result);
      const page = result.data;
      if (!page || typeof page !== 'object' || (page.items !== undefined && !Array.isArray(page.items)))
        return { status: 'unavailable' };
      return { page: { ...page, items: page.items?.filter((row) => row && typeof row === 'object') } };
    }).catch(failure);
    return await Promise.race([api, deadline]);
  } catch (error) {
    return failure(error);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

function validTimestamp(value: string | undefined) {
  const parsed = /^\d+$/.test(value ?? '') ? Number(value) : 0;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function topicReply(message: Message) {
  return !!message.thread_id && [message.root_id, message.parent_id].some((id) => id && id !== message.message_id);
}

function inConversation(item: Message, source: Incoming) {
  if (item.chat_id !== source.chatId) return false;
  return source.threadId ? item.thread_id === source.threadId : !topicReply(item);
}

export function parseFeishuContent(type: string, content: string, ownMentions: string[] = []) {
  const body = JSON.parse(content);
  const attachments: MessageAttachment[] = [];
  let text = '';
  if (type === 'text') text = body.text;
  if (type === 'post') text = postText(body, attachments, ownMentions);
  if (type === 'image') attachments.push({ type, key: body.image_key });
  if (type === 'file') attachments.push({ type, key: body.file_key, name: body.file_name });
  return { text, attachments };
}

function postText(body: unknown, attachments?: MessageAttachment[], ownMentions?: string[]) {
  if (!body || typeof body !== 'object') return '';
  const post = body as { title?: unknown; content?: unknown };
  const content = Array.isArray(post.content) ? post : Object.values(body).find((locale) =>
    locale && typeof locale === 'object' && Array.isArray(locale.content),
  ) as typeof post | undefined;
  if (!content || !Array.isArray(content.content)) return '';
  const title = typeof content.title === 'string' ? content.title : '';
  let hasText = Boolean(title.trim());
  const imageNumbers = new Map<string, number>();
  const lines = content.content.filter(Array.isArray).map((paragraph) => paragraph.map((node) => {
    if (node?.tag === 'img' && attachments) {
      if (!imageNumbers.has(node.image_key)) {
        imageNumbers.set(node.image_key, attachments.push({ type: 'image', key: node.image_key }));
      }
      return '[图片' + imageNumbers.get(node.image_key) + ']';
    }
    if (node?.tag === 'at' && ownMentions?.includes(node.user_id)) return '';
    if (node?.tag === 'at' || (typeof node?.text === 'string' && node.text.trim())) hasText = true;
    if (typeof node?.text === 'string') return node.text;
    if (node?.tag === 'at') {
      const name = typeof node.user_name === 'string' ? node.user_name.trim() : '';
      if (name) return '@' + name;
      if (typeof node.user_id === 'string' && node.user_id) {
        return node.user_id.startsWith('@') ? node.user_id : '@' + node.user_id;
      }
    }
    if (node?.tag === 'img') return '[图片]';
    if (node?.tag === 'media') return '[视频]';
    return '';
  }).join('')).filter(Boolean);
  if (attachments?.length && !hasText) return '';
  return [title, ...lines].filter(Boolean).join('\n');
}

const messageLabels: Record<string, string> = {
  image: '图片', file: '文件', audio: '语音', media: '视频', sticker: '表情',
  interactive: '消息卡片', share_chat: '群名片', share_user: '个人名片', merge_forward: '合并转发',
};

function bodyText(item: Message) {
  if (item.msg_type !== 'text' && item.msg_type !== 'post') return `[${messageLabels[item.msg_type ?? ''] ?? '消息'}]`;
  try {
    const body = JSON.parse(item.body?.content ?? 'null');
    const text = item.msg_type === 'post' ? postText(body) : body?.text;
    if (typeof text !== 'string') return '';
    const mentions = new Map(item.mentions?.map(({ key, name }) => [key, '@' + name]));
    return text.replace(/@_user_\d+/g, (key) => mentions.get(key) ?? key).trim();
  } catch {
    return '';
  }
}

function historyMessage(item: Message, source: Incoming, sentAt: number, passedTrigger = false): HistoryMessage | undefined {
  const id = item.message_id;
  const createdAt = validTimestamp(item.create_time);
  if (!id || id === source.id || !createdAt || createdAt > sentAt || item.deleted || !inConversation(item, source)) return;
  // A descending page locates same-millisecond messages relative to the exact triggering event.
  if (createdAt === sentAt && !passedTrigger) return;
  const text = bodyText(item);
  if (!text || (source.kind === 'dm' && /^PC-[0-9A-F]{18}$/i.test(text))) return;
  return { id, text, createdAt, sender: item.sender?.id };
}

function readMessage(client: Client, signal: AbortSignal, id: string) {
  return request(client, signal, `${messagesUrl}/${encodeURIComponent(id)}`);
}

export async function readAttachments(client: Client, source: Incoming, id: string) {
  const result = await readMessage(client, AbortSignal.timeout(requestBudgetMs), id);
  if ('status' in result) throw new ActionError(result.status === 'permission'
    ? '没有读取原消息的权限。' : '暂时无法读取原消息，可能已撤回或删除。');
  const item = result.page.items?.find(row => row.message_id === id);
  if (!item || item.deleted || !inConversation(item, source) ||
      (id === source.rootId && topicReply(item)) ||
      (source.sentAt && (validTimestamp(item.create_time) ?? Infinity) > source.sentAt))
    throw new ActionError('原消息已撤回或不在当前可读范围内。');
  if (!['post', 'file', 'image'].includes(item.msg_type ?? '')) return [];
  return parseFeishuContent(item.msg_type!, item.body?.content ?? '').attachments;
}

function ascending(messages: HistoryMessage[]) {
  return messages.reverse().sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export async function readFeishuHistory(client: Client, source: Incoming, query: HistoryQuery = {}): Promise<HistoryResult> {
  if (query.preview && !source.threadId) return { messages: [], status: 'unavailable' };
  const cursor = !query.preview && query.pageToken ? /^(seen|unseen):(.+)$/s.exec(query.pageToken) : undefined;
  if (!query.preview && query.pageToken && !cursor) return { messages: [], status: 'unavailable' };
  const signal = AbortSignal.timeout(requestBudgetMs);
  let sentAt = source.sentAt;
  let rootId = source.rootId;
  if (!sentAt || (query.preview && !rootId)) {
    const trigger = await readMessage(client, signal, source.id);
    if ('status' in trigger) {
      if (!sentAt) return { messages: [], status: trigger.status };
    } else {
      const item = trigger.page.items?.find((row) => row.message_id === source.id && inConversation(row, source));
      sentAt ??= validTimestamp(item?.create_time);
      rootId ??= item?.root_id ?? (item && source.threadId ? source.id : undefined);
    }
  }
  if (!sentAt) return { messages: [], status: 'unavailable' };
  const replies = new Map<string, HistoryMessage>();
  let root: HistoryMessage | undefined;
  let rootItem: Message | undefined;
  let pageToken = cursor?.[2];
  let status: HistoryResult['status'] = 'ok';
  let passedTrigger = cursor?.[1] === 'seen';
  for (let index = 0; index < (query.preview ? maxPreviewPages : 1); index++) {
    const result = await request(client, signal, messagesUrl, {
      container_id_type: source.threadId ? 'thread' : 'chat',
      container_id: source.threadId ?? source.chatId,
      sort_type: 'ByCreateTimeDesc',
      page_size: pageSize,
      ...(source.threadId ? {} : { end_time: String(Math.ceil(sentAt / 1000)) }),
      ...(pageToken ? { page_token: pageToken } : {}),
    });
    if ('status' in result) {
      if (!replies.size && !root) return { messages: [], status: result.status };
      status = 'partial';
      break;
    }
    for (const item of result.page.items ?? []) {
      if (item.message_id === source.id && inConversation(item, source) && validTimestamp(item.create_time) === sentAt) {
        passedTrigger = true;
        continue;
      }
      const message = historyMessage(item, source, sentAt, passedTrigger);
      if (!message) continue;
      if (query.preview) {
        rootId ??= item.root_id;
        if (rootId ? message.id === rootId : !topicReply(item)) {
          root = message;
          rootItem = item;
          rootId = message.id;
          continue;
        }
      }
      if (!replies.has(message.id)) replies.set(message.id, message);
    }
    const next = result.page.has_more && typeof result.page.page_token === 'string' ? result.page.page_token : undefined;
    if (result.page.has_more && (!next || next === pageToken)) status = 'partial';
    pageToken = next && next !== pageToken ? next : undefined;
    if (!query.preview || replies.size >= previewSize || !pageToken) break;
  }
  if (!query.preview) {
    return {
      messages: ascending([...replies.values()]),
      status: pageToken && !replies.size ? 'partial' : status,
      // The Bridge authenticates this cursor for the originating request before returning it to the agent.
      nextPageToken: pageToken && `${passedTrigger ? 'seen' : 'unseen'}:${pageToken}`,
    };
  }
  if (pageToken && replies.size < previewSize) status = 'partial';
  if (!root && rootId && rootId !== source.id) {
    const result = await readMessage(client, signal, rootId);
    if ('page' in result) {
      const item = result.page.items?.find((candidate) => candidate.message_id === rootId);
      if (item) {
        rootItem = item;
        root = historyMessage(item, source, sentAt);
      }
    } else if (!replies.size) {
      return { messages: [], status: result.status };
    }
  }
  if (!root && rootId !== source.id) status = 'partial';
  const recent = ascending([...replies.values()]).slice(-previewSize);
  const preview: HistoryResult = { messages: root ? [root, ...recent] : recent, status };
  if (root && rootItem && !topicReply(rootItem) && rootItem.body?.content) {
    try {
      const { attachments } = parseFeishuContent(rootItem.msg_type ?? '', rootItem.body.content);
      if (attachments.length) preview.root = { id: root.id, attachments };
    } catch {
      preview.status = 'partial';
    }
  }
  return preview;
}
