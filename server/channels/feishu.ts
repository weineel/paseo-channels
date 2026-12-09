import { loadSdk } from './sdk.ts';
import type { Client, WSClient } from '@larksuiteoapi/node-sdk';
import type { ChannelAdapter, Incoming } from '../../shared/channel.ts';
import { credential, replyBatch, replyKey, textChunks } from './common.ts';

interface FeishuEvent {
  sender: { sender_type: string; sender_id?: { open_id?: string } };
  message: {
    message_type: string;
    chat_type: string;
    chat_id: string;
    message_id: string;
    content: string;
    thread_id?: string;
    mentions?: { key: string; name: string; id: { open_id?: string } }[];
  };
}

export function feishuMessage({ sender, message }: FeishuEvent, ownId: string): Incoming | null {
  const senderId = sender.sender_id?.open_id;
  if (
    sender.sender_type !== 'user' ||
    !senderId ||
    !message.message_id ||
    !message.chat_id ||
    message.message_type !== 'text' ||
    !['group', 'p2p'].includes(message.chat_type)
  )
    return null;
  const mentions = message.mentions ?? [];
  const mentioned = mentions.some((entry) => entry.id?.open_id === ownId);
  if (message.chat_type === 'group' && !mentioned) return null;
  let text: string;
  try {
    text = JSON.parse(message.content).text;
  } catch {
    return null;
  }
  if (typeof text !== 'string') return null;
  // The event contains placeholders, e.g. @_user_1. Match the complete placeholder.
  const replacements = new Map(mentions.map((m) => [m.key, m.id.open_id === ownId ? '' : '@' + m.name]));
  text = text.replace(/@_user_\d+/g, (key) => replacements.get(key) ?? key).trim();
  if (!text) return null;
  return {
    id: message.message_id,
    senderId,
    chatId: message.chat_id,
    kind: message.chat_type === 'p2p' ? 'dm' : 'group',
    mentioned,
    text,
    threadId: message.thread_id,
  };
}

export function feishuReply(message: Incoming, text: string, batch: string, index: number) {
  return {
    path: { message_id: message.id },
    data: {
      uuid: replyKey(message.id, batch, index),
      msg_type: 'text',
      content: JSON.stringify({ text }),
      ...(message.threadId ? { reply_in_thread: true } : {}),
    },
  };
}

// SDK errors include the raw HTTP request. Report only adapter-owned status.
const noop = () => {};
const logger = { error: noop, warn: noop, info: noop, debug: noop, trace: noop };

function logFailure(stage: 'sdk' | 'identity' | 'socket' | 'reaction', error: unknown) {
  // SDK and HTTP error objects can contain credentials. Only retain allowlisted diagnostics.
  const details = error as {
    code?: unknown;
    response?: { status?: unknown; data?: { code?: unknown } };
  } | null;
  const systemCodes = [
    'MODULE_NOT_FOUND',
    'ERR_REQUIRE_ESM',
    'ERR_MODULE_NOT_FOUND',
    'ETIMEDOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ERR_BAD_REQUEST',
    'ERR_BAD_RESPONSE',
    'CERT_HAS_EXPIRED',
  ];
  const codes: (number | string)[] = [];
  if (typeof details?.code === 'string' && systemCodes.includes(details.code)) codes.push(details.code);
  for (const candidate of [details?.response?.status, details?.response?.data?.code, details?.code]) {
    if (typeof candidate === 'number' && Number.isSafeInteger(candidate)) codes.push(candidate);
  }
  console.warn(
    `[paseo-channel] feishu ${stage} failed` + (codes.length ? ' (' + codes.join(', ') + ')' : ''),
  );
}

export const feishu: ChannelAdapter = {
  create(credentials, receive, status) {
    const appId = credential(credentials, 'appId');
    const appSecret = credential(credentials, 'appSecret');
    const chatNames = new Map<string, { name?: string; lookup: Promise<string | undefined> }>();
    let client: Client | undefined;
    let socket: WSClient | undefined;
    let stopped = false;
    return {
      async start() {
        status('connecting');
        let stage: 'sdk' | 'identity' | 'socket' = 'sdk';
        try {
          const sdk = loadSdk<typeof import('@larksuiteoapi/node-sdk')>('@larksuiteoapi/node-sdk');
          if (stopped) return;
          stage = 'identity';
          const config = { appId, appSecret, loggerLevel: sdk.LoggerLevel.fatal, logger };
          const api = new sdk.Client(config);
          client = api;
          const bot = await api.request<{ code: number; bot?: { open_id?: string } }>({
            method: 'GET',
            url: '/open-apis/bot/v3/info',
          });
          if (stopped) return;
          const ownId = bot.bot?.open_id;
          if (bot.code !== 0 || !ownId)
            throw Object.assign(new Error('身份验证失败'), { code: bot.code });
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
              incoming.chatName = chatNames.get(incoming.chatId)?.name;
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
              if (!stopped) status('online');
            },
            onReconnecting: () => {
              if (!stopped) status('connecting');
            },
            onError: (error) => {
              if (!stopped) {
                logFailure('socket', error);
                status('error');
              }
            },
          });
          await socket.start({ eventDispatcher: dispatcher });
        } catch (error) {
          if (!stopped) {
            logFailure(stage, error);
            status('error');
            throw new Error('飞书连接失败，请检查应用凭据、机器人能力和网络');
          }
        }
      },
      async stop() {
        stopped = true;
        socket?.close({ force: true });
      },
      async chatName(message) {
        if (!client || stopped) return;
        const cached = chatNames.get(message.chatId);
        if (cached) return cached.lookup;
        const url =
          message.kind === 'group'
            ? '/open-apis/im/v1/chats/' + encodeURIComponent(message.chatId)
            : '/open-apis/contact/v3/users/' +
              encodeURIComponent(message.senderId) +
              '?user_id_type=open_id';
        const lookup = client
          .request<{ data?: { name?: string; user?: { name?: string } } }>({
            method: 'GET',
            url,
            timeout: 700,
          })
          .then((response) => response.data?.name || response.data?.user?.name)
          .catch(() => undefined);
        const entry: { name?: string; lookup: Promise<string | undefined> } = { lookup };
        if (chatNames.size >= 256) chatNames.delete(chatNames.keys().next().value!);
        chatNames.set(message.chatId, entry);
        entry.name = await lookup;
        if (!entry.name && chatNames.get(message.chatId) === entry) chatNames.delete(message.chatId);
        return entry.name;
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
          logFailure('reaction', error);
          throw new Error('飞书表情回应失败，请检查表情权限和原消息状态');
        }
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
            const receipt = response.data;
            if (receipt?.message_id)
              delivery?.receipt?.({
                messageId: receipt.message_id,
                parentId: receipt.parent_id,
                chatId: receipt.chat_id,
                threadId: receipt.thread_id,
              });
          }
        } catch {
          throw new Error('飞书回复失败，请检查发消息权限和原消息状态');
        }
      },
    };
  },
};
