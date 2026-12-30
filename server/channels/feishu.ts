import { downloadAttachment } from './feishu-download.ts';
import { ReactionRejectedError } from '../errors.ts';
import { loadSdk } from './sdk.ts';
import type { Client, HttpInstance, WSClient } from '@larksuiteoapi/node-sdk';
import { maxProgressSources, type ChannelAdapter, type FeishuAttachment, type Incoming, type ProgressToolCall, type ProgressView } from '../../shared/channel.ts';
import type { ConnectionError } from '../../shared/model.ts';
import { trustedAvatarUrl } from './avatar.ts';
import { credential, diagnosticCodes, replyBatch, replyKey, textChunks } from './common.ts';
import { parseFeishuContent, readAttachments, readFeishuHistory } from './feishu-history.ts';

interface FeishuEvent {
  sender: { sender_type: string; sender_id?: { open_id?: string } };
  message: {
    message_type: string;
    chat_type: string;
    chat_id: string;
    message_id: string;
    create_time?: string;
    content: string;
    thread_id?: string;
    root_id?: string;
    parent_id?: string;
    mentions?: { key: string; name: string; id: { open_id?: string } }[];
  };
}

interface FeishuReplyReceipt {
  message_id?: string;
  parent_id?: string;
  chat_id?: string;
  thread_id?: string;
}

function replyReceipt(data?: FeishuReplyReceipt) {
  if (!data?.message_id) return;
  return {
    messageId: data.message_id,
    parentId: data.parent_id,
    chatId: data.chat_id,
    threadId: data.thread_id,
  };
}

export function feishuMessage({ sender, message }: FeishuEvent, ownId: string): Incoming | null {
  const senderId = sender.sender_id?.open_id;
  if (
    sender.sender_type !== 'user' ||
    !senderId ||
    !message.message_id ||
    !message.chat_id ||
    !['text', 'post', 'image', 'file'].includes(message.message_type) ||
    !['group', 'p2p'].includes(message.chat_type)
  )
    return null;
  const mentions = message.mentions ?? [];
  const mentioned = mentions.some((entry) => entry.id?.open_id === ownId);
  if (message.chat_type === 'group' && !mentioned) return null;
  let text: string;
  let attachments: FeishuAttachment[];
  try {
    const ownMentions = mentions.filter(m => m.id?.open_id === ownId).map(m => m.key);
    ({ text, attachments } = parseFeishuContent(message.message_type, message.content, [ownId, ...ownMentions]));
  } catch {
    return null;
  }
  if (typeof text !== 'string') return null;
  // The event contains placeholders, e.g. @_user_1. Match the complete placeholder.
  const replacements = new Map(mentions.map((m) => [m.key, m.id.open_id === ownId ? '' : '@' + m.name]));
  text = text.replace(/@_user_\d+/g, (key) => replacements.get(key) ?? key).trim();
  const parentId = !message.thread_id || (message.root_id && message.parent_id !== message.root_id)
    ? message.parent_id : undefined;
  if (!text && !attachments.length && !parentId && message.chat_type === 'p2p') return null;
  const createTime = message.create_time ?? '';
  const sentAt = /^\d+$/.test(createTime) ? Number(createTime) : 0;
  return {
    id: message.message_id,
    senderId,
    chatId: message.chat_id,
    kind: message.chat_type === 'p2p' ? 'dm' : 'group',
    mentioned,
    text,
    ...(attachments.length && { attachments }),
    ...(parentId && { parentId }),
    ...(Number.isSafeInteger(sentAt) && sentAt > 0 ? { sentAt } : {}),
    threadId: message.thread_id,
    ...(message.thread_id && message.root_id ? { rootId: message.root_id } : {}),
  };
}

function replyPayload(message: Incoming, msgType: string, content: string, batch: string, index: number) {
  return {
    path: { message_id: message.id },
    data: {
      uuid: replyKey(message.id, batch, index),
      msg_type: msgType,
      content,
      ...(message.threadId ? { reply_in_thread: true } : {}),
    },
  };
}

export function feishuReply(message: Incoming, text: string, batch: string, index: number) {
  return replyPayload(message, 'text', JSON.stringify({ text }), batch, index);
}

const maxProgressCardBytes = 30 * 1024;
const maxProgressCardElements = 200;

function sourceLabel(title: string) {
  const characters = Array.from(title);
  return characters.length > 24 ? `${characters.slice(0, 24).join('')}…` : title;
}

function sourceElements(sources: NonNullable<ProgressToolCall['sources']>, layout: 'buttons' | 'links') {
  if (layout === 'links') {
    const links = sources.map(({ title, url }) => {
      const label = sourceLabel(title)
        .replace(/[\\[\]`*_]/g, '\\$&')
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      const destination = url.replace(/[<>\\\s]/g, encodeURIComponent).replaceAll('&', '&amp;');
      return `[${label}](<${destination}>)`;
    });
    return { tag: 'markdown', content: links.join(' · ') };
  }
  return {
    tag: 'column_set',
    flex_mode: 'flow',
    horizontal_spacing: '4px',
    columns: sources.map(({ title, url }) => ({
      tag: 'column',
      width: 'auto',
      elements: [{
        tag: 'button',
        type: 'default',
        size: 'tiny',
        text: { tag: 'plain_text', content: sourceLabel(title) },
        behaviors: [{ type: 'open_url', default_url: url }],
      }],
    })),
  };
}

function renderProgressCard(view: ProgressView, sourceLayout: 'buttons' | 'links', sourcesPerCall = maxProgressSources) {
  const text = (content: string) => ({ tag: 'plain_text', content });
  const paragraph = (content: string) => ({ tag: 'div', text: text(content) });
  const panel = (title: string, elements: object[], elementId?: string) => ({
    tag: 'collapsible_panel',
    element_id: elementId,
    expanded: false,
    padding: '4px 0 0 0',
    vertical_spacing: '4px',
    header: {
      title: text(title),
      icon: { tag: 'standard_icon', token: 'right-small-ccm_outlined', size: '16px 16px' },
      icon_position: 'follow_text',
      icon_expanded_angle: 90,
    },
    elements,
  });

  const markdown = (value = '') => {
    const content = value
      .trimEnd()
      .replace(/^\s*\n/, '')
      // Keep model-generated Feishu mention tags as text when rendering Markdown.
      .replace(/<\/?at(?=[\s/>])/gi, (tag) => '&lt;' + tag.slice(1));
    return content ? [{ tag: 'markdown', content }] : [];
  };
  const tool = (call: ProgressToolCall, elementId?: string) => {
    const label = `${call.title} · ${call.status}`;
    const details: object[] = call.detail ? [paragraph(call.detail)] : [];
    const sources = call.sources?.slice(0, sourcesPerCall);
    if (sources?.length) {
      details.push(sourceElements(sources, sourceLayout));
    }
    return details.length ? panel(label, details, elementId) : paragraph(label);
  };

  const answer = markdown(view.answer);
  const statusLine = view.title === '已完成' && answer.length ? [] : [paragraph(view.title)];
  const elements: object[] = [];
  if (view.timeline?.length) {
    const rows: object[] = [];
    let toolNumber = 0;
    for (const item of view.timeline) {
      if (item.type === 'text') rows.push(...markdown(item.text));
      else rows.push(tool(item.call, `tool_${++toolNumber}`));
    }
    if (view.answer !== undefined && rows.length) {
      elements.push(panel(view.title, rows, 'progress'));
    } else {
      elements.push(...statusLine, ...rows);
    }
    elements.push(...answer);
  } else {
    const calls = view.toolCalls?.calls ?? [];
    const rows = calls.map((call) => tool(call));
    const omitted = view.toolCalls?.omitted ?? 0;
    if (omitted) {
      rows.unshift(paragraph(`另有 ${omitted} 个较早的工具调用`));
    }
    const activity = view.title === '执行中' && view.toolCalls?.activeTitle;
    const status = calls.length
      ? [panel(view.title, [panel(`调用了 ${calls.length + omitted} 次工具`, rows, 'tools')], 'progress')]
      : statusLine;
    elements.push(...status, ...answer);
    if (activity) elements.push(paragraph(activity));
  }
  return {
    schema: '2.0',
    config: { update_multi: true },
    body: {
      padding: '8px 12px',
      vertical_spacing: '4px',
      elements,
    },
  };
}

function countCardElements(value: object): number {
  return Number('tag' in value) + Object.values(value)
    .filter((child): child is object => typeof child === 'object' && child !== null)
    .reduce((count, child) => count + countCardElements(child), 0);
}

function serializeProgressCard(card: ReturnType<typeof renderProgressCard>) {
  if (countCardElements(card) > maxProgressCardElements) return;
  const content = JSON.stringify(card);
  if (Buffer.byteLength(content) <= maxProgressCardBytes) return content;
}

function progressCard(view: ProgressView) {
  const content = serializeProgressCard(renderProgressCard(view, 'buttons'));
  if (content) return content;
  const hasSources = view.timeline?.length
    ? view.timeline.some((item) => item.type === 'tool' && item.call.sources?.length)
    : view.toolCalls?.calls.some((call) => call.sources?.length);
  if (!hasSources) return;

  // Pack sources into fewer card elements, then shorten each list if the card is still too large.
  for (const sourcesPerCall of [maxProgressSources, 4, 2, 1, 0]) {
    const compact = serializeProgressCard(renderProgressCard(view, 'links', sourcesPerCall));
    if (compact) return compact;
  }
}

// SDK errors include the raw HTTP request. Report only adapter-owned status.
const noop = () => {};
const logger = { error: noop, warn: noop, info: noop, debug: noop, trace: noop };

function logFailure(stage: ConnectionError['stage'] | 'reaction', codes: ConnectionError['codes']) {
  console.warn(
    `[paseo-channel] feishu ${stage} failed` + (codes.length ? ' (' + codes.join(', ') + ')' : ''),
  );
}

function chatNameUrl(chatId: string) {
  return '/open-apis/im/v1/chats/' + encodeURIComponent(chatId);
}

function senderNameUrl(senderId: string) {
  return '/open-apis/contact/v3/users/' + encodeURIComponent(senderId) + '?user_id_type=open_id';
}

const maxContactRequests = 8;
const failedContactRetryMs = 30_000;
const tokenRequestTimeoutMs = 5_000;
const botInfoUrl = '/open-apis/bot/v3/info';
type NameLookup = { name?: string; retryAt?: number; lookup: Promise<string | undefined> };
type BotInfo = { code: number; bot?: { open_id?: string; avatar_url?: string | null } };

function botAvatar(info: BotInfo) {
  const avatar = info.bot?.avatar_url;
  return avatar === null || avatar === '' ? null : trustedAvatarUrl(avatar, ['.feishucdn.com']);
}

async function requestName(client: Client, url: string, onSettled?: () => void): Promise<string | undefined> {
  const timeout = 700;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The SDK's request timeout starts after token acquisition. Bound both operations.
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
        abort.abort();
      }, timeout);
    });
    const request = async () =>
      client.request<{ code?: number; data?: { name?: string; user?: { name?: string } } }>({
        method: 'GET', url, timeout, signal: abort.signal,
      });
    const response = await Promise.race([request().finally(onSettled), deadline]);
    if (!response || (response.code !== undefined && response.code !== 0)) return;
    return response.data?.user?.name?.trim() || response.data?.name?.trim() || undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export const feishu: ChannelAdapter = {
  create(credentials, receive, status) {
    const appId = credential(credentials, 'appId');
    const appSecret = credential(credentials, 'appSecret');
    const names = new Map<string, NameLookup>();
    let client: Client | undefined;
    let socket: WSClient | undefined;
    let botId: string | undefined;
    let startupInfo: BotInfo | undefined;
    let avatarRequest: AbortController | undefined;
    let stopped = false;
    let contactRequests = 0;
    async function lookupName(url: string, contact = false) {
      if (!client || stopped) return;
      const cached = names.get(url);
      if (cached && (cached.retryAt === undefined || cached.retryAt > Date.now())) return cached.lookup;
      if (contact && contactRequests >= maxContactRequests) return;
      if (contact) contactRequests++;
      const entry: NameLookup = {
        lookup: requestName(client, url, contact ? () => { contactRequests--; } : undefined),
      };
      if (names.size >= 256) names.delete(names.keys().next().value!);
      names.set(url, entry);
      entry.name = await entry.lookup;
      if (!entry.name && names.get(url) === entry) {
        if (contact) entry.retryAt = Date.now() + failedContactRetryMs;
        else names.delete(url);
      }
      return entry.name;
    }
    function reportFailure(stage: 'sdk' | 'identity' | 'socket', error: unknown) {
      avatarRequest?.abort();
      const codes = diagnosticCodes(error);
      // The SDK's terminal endpoint-discovery error wraps the numeric code in its message.
      if (stage === 'socket' && error instanceof Error && !codes.length) {
        const match = /^pullConnectConfig failed: code=([1-9]\d{0,9}),/.exec(error.message);
        if (match) codes.push(Number(match[1]));
      }
      logFailure(stage, codes);
      status('error', { stage, codes });
    }
    async function messageRequest<T = unknown>(
      method: 'POST' | 'PATCH' | 'DELETE',
      path: string,
      data?: object,
    ) {
      if (!client || stopped) throw new Error('飞书连接已停止');
      try {
        const result = await client.request<{ code: number; data?: T }>({
          method,
          url: '/open-apis/im/v1/messages/' + path,
          data,
          timeout: 4000,
        });
        if (result.code !== 0) throw Object.assign(new Error(), { code: result.code });
        return result.data;
      } catch (error) {
        const failure = error as { code?: number; response?: { data?: { code?: number } } };
        const code = failure?.response?.data?.code ?? failure?.code;
        // A persisted receipt may already be absent after an interrupted cleanup.
        if (method === 'DELETE' && (code === 230110 || code === 231003 || code === 231011)) return;
        throw new Error('飞书消息操作失败，请检查应用权限和消息状态');
      }
    }
    return {
      async start() {
        status('connecting');
        let stage: 'sdk' | 'identity' | 'socket' = 'sdk';
        try {
          const sdk = loadSdk<typeof import('@larksuiteoapi/node-sdk')>('@larksuiteoapi/node-sdk');
          if (stopped) return;
          stage = 'identity';
          const config = { appId, appSecret, loggerLevel: sdk.LoggerLevel.fatal, logger };
          // The SDK's default response interceptor unwraps the Axios response.
          const http = sdk.defaultHttpInstance as HttpInstance;
          const api = new sdk.Client({
            ...config,
            httpInstance: {
              ...http,
              post(url, data, options) {
                if (!url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
                  return http.post(url, data, options);
                }
                // The SDK gets a token before forwarding the request's abort signal.
                const tokenOptions = {
                  ...options,
                  timeout: tokenRequestTimeoutMs,
                  signal: AbortSignal.timeout(tokenRequestTimeoutMs),
                };
                return http.post(url, data, tokenOptions);
              },
            },
          });
          client = api;
          const bot = await api.request<BotInfo>({ method: 'GET', url: botInfoUrl });
          if (stopped) return;
          const ownId = bot.bot?.open_id;
          if (bot.code !== 0 || !ownId)
            throw Object.assign(new Error('身份验证失败'), { code: bot.code });
          botId = ownId;
          startupInfo = bot;
          stage = 'socket';
          const dispatcher = new sdk.EventDispatcher({
            loggerLevel: sdk.LoggerLevel.fatal,
            logger,
          }).register({
            'im.message.receive_v1': async (event) => {
              if (stopped || (event.app_id && event.app_id !== appId)) return;
              const incoming = feishuMessage(event, ownId);
              if (!incoming) return;
              // Calling receive before any await preserves admission order across chats and connections.
              const url = incoming.kind === 'group' ? chatNameUrl(incoming.chatId) : senderNameUrl(incoming.senderId);
              incoming.chatName = names.get(url)?.name;
              await receive(incoming);
            },
          });
          socket = new sdk.WSClient({
            ...config,
            handshakeTimeoutMs: 20000,
            onReady: () => {
              if (!stopped) status('online');
            },
            onReconnected: () => {
              if (stopped) return;
              startupInfo = undefined;
              avatarRequest?.abort();
              status('online');
            },
            onReconnecting: () => {
              if (stopped) return;
              avatarRequest?.abort();
              status('connecting');
            },
            onError: (error) => {
              if (!stopped) reportFailure('socket', error);
            },
          });
          await socket.start({ eventDispatcher: dispatcher });
        } catch (error) {
          if (!stopped) {
            reportFailure(stage, error);
            throw new Error('飞书连接失败，请检查应用凭据、机器人能力和网络');
          }
        }
      },
      async stop() {
        stopped = true;
        avatarRequest?.abort();
        socket?.close({ force: true });
      },
      async avatar() {
        if (!client || stopped || !botId) return;
        if (startupInfo) {
          const info = startupInfo;
          startupInfo = undefined;
          return botAvatar(info);
        }
        avatarRequest?.abort();
        const request = new AbortController();
        avatarRequest = request;
        const timeout = 1_500;
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]);
        // Token acquisition can precede the SDK's own HTTP timeout.
        const canceled = new Promise<undefined>((resolve) => {
          signal.addEventListener('abort', () => resolve(undefined), { once: true });
        });
        try {
          const info = await Promise.race([
            client.request<BotInfo>({ method: 'GET', url: botInfoUrl, timeout, signal }),
            canceled,
          ]);
          if (!signal.aborted && info?.code === 0 && info.bot?.open_id === botId) return botAvatar(info);
        } catch {
          // A failed avatar lookup does not affect the active connection.
        } finally {
          if (avatarRequest === request) avatarRequest = undefined;
          request.abort();
        }
      },
      chatName(message) {
        return message.kind === 'group'
          ? lookupName(chatNameUrl(message.chatId))
          : lookupName(senderNameUrl(message.senderId), true);
      },
      senderName(senderId) {
        return lookupName(senderNameUrl(senderId), true);
      },
      async downloadAttachment(id, file, signal) {
        if (!client || stopped) throw new Error('飞书连接不可用。');
        return downloadAttachment(client, id, file, signal);
      },
      async readAttachments(message, id) {
        if (!client || stopped) throw new Error('飞书连接不可用。');
        return readAttachments(client, message, id);
      },
      async readHistory(message, query) {
        if (!client || stopped) return { messages: [], status: 'unavailable' };
        const result = await readFeishuHistory(client, message, query);
        if (stopped) return { messages: [], status: 'unavailable' };
        const senders = [...new Set(result.messages.map(({ sender }) => sender).reverse())];
        const displayNames = new Map(await Promise.all(senders.map(async (sender) => [
          sender, sender?.startsWith('ou_') ? await lookupName(senderNameUrl(sender), true) : undefined,
        ] as const)));
        if (stopped) return { messages: [], status: 'unavailable' };
        return {
          ...result,
          messages: result.messages.map((entry) => ({ ...entry, sender: displayNames.get(entry.sender) ?? entry.sender })),
        };
      },
      async acknowledge(message, emoji, assertCurrent) {
        if (!client || stopped) throw new Error('飞书连接已停止');
        assertCurrent?.();
        try {
          // The generated messageReaction.create method cannot set a per-request timeout.
          const response = await client.request<{ code: number; data?: { reaction_id?: string } }>({
            method: 'POST',
            url: '/open-apis/im/v1/messages/' + encodeURIComponent(message.id) + '/reactions',
            data: { reaction_type: { emoji_type: emoji } },
            timeout: 4000,
          });
          if (response.code !== 0)
            throw Object.assign(new Error('飞书拒绝表情回应'), { code: response.code });
          const reactionId = response.data?.reaction_id;
          if (typeof reactionId !== 'string' || !reactionId) throw new Error('缺少飞书表情回执');
          return { reactionId };
        } catch (error) {
          logFailure('reaction', diagnosticCodes(error));
          const details = error as { code?: number; response?: { status?: number; data?: { code?: number } } } | null;
          const code = details?.response?.data?.code ?? details?.code;
          const status = details?.response?.status;
          const message = '飞书表情回应失败，请检查表情权限和原消息状态';
          if (status === 403 || status === 404 || [99991672, 230110, 231002, 231003, 231008].includes(code ?? 0))
            throw new ReactionRejectedError(message);
          throw new Error(message);
        }
      },
      async removeReaction(message, reactionId) {
        await messageRequest(
          'DELETE',
          encodeURIComponent(message.id) + '/reactions/' + encodeURIComponent(reactionId),
        );
      },
      async removeNotice(message, receipt) {
        if (receipt.messageId === message.id || (receipt.chatId && receipt.chatId !== message.chatId))
          throw new Error('飞书开始回执与原消息不匹配');
        await messageRequest('DELETE', encodeURIComponent(receipt.messageId));
      },
      async startProgress(message, view) {
        const content = progressCard(view);
        if (!content) return undefined;
        const { data } = replyPayload(message, 'interactive', content, 'progress', 0);
        const result = await messageRequest<FeishuReplyReceipt>(
          'POST',
          encodeURIComponent(message.id) + '/reply',
          data,
        );
        const receipt = replyReceipt(result);
        if (!receipt) throw new Error('飞书未返回进度消息标识');
        return receipt;
      },
      async updateProgress(message, receipt, view) {
        if (receipt.chatId && receipt.chatId !== message.chatId) return false;
        const content = progressCard(view);
        if (!content) return false;
        await messageRequest('PATCH', encodeURIComponent(receipt.messageId), { content });
        return true;
      },
      async reply(message, text, delivery) {
        if (!client || stopped) throw new Error('飞书连接已停止');
        try {
          const batch = replyBatch(text, delivery);
          for (const chunk of textChunks(text, 3500, delivery)) {
            const response = await client.im.v1.message.reply(
              feishuReply(message, chunk.text, batch, chunk.index),
            );
            if (response.code !== 0) throw new Error('飞书拒绝回复');
            const receipt = replyReceipt(response.data);
            if (receipt) delivery?.receipt?.(receipt);
          }
        } catch {
          throw new Error('飞书回复失败，请检查发消息权限和原消息状态');
        }
      },
    };
  },
};
