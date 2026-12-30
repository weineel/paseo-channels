import { setTimeout as delay } from 'node:timers/promises';
import type { ChannelAdapter, Incoming, MessageAttachment, ProgressView } from '../../shared/channel.ts';
import { attachmentType, fetchAttachment } from './attachment-download.ts';
import { downloadAvatar, maxAvatarBytes } from './avatar.ts';
import { credential, diagnosticCodes, textChunks } from './common.ts';

interface BotUser {
  id: number;
  username?: string;
  is_bot?: boolean;
  first_name?: string;
}
interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  media_group_id?: string;
  from?: BotUser;
  sender_chat?: unknown;
  chat: { id: number; type: string; title?: string };
  text?: string;
  photo?: { file_id: string; width: number; height: number }[];
  document?: { file_id: string; file_name?: string; mime_type?: string };
  caption?: string;
  caption_entities?: TelegramMessage['entities'];
  entities?: { type: string; offset: number; length: number; user?: BotUser }[];
}

function normalize(message: TelegramMessage, bot: BotUser): Incoming | null {
  if (!message.from || message.from.is_bot || message.sender_chat) return null;
  const dm = message.chat.type === 'private';
  if (!dm && !['group', 'supergroup'].includes(message.chat.type)) return null;
  const photo = message.photo?.reduce((best, item) =>
    item.width * item.height > best.width * best.height ? item : best, message.photo[0]);
  const doc = message.document;
  let file: MessageAttachment | undefined;
  if (photo) file = { type: 'image', key: photo.file_id };
  else if (doc) file = { type: attachmentType(doc.mime_type, doc.file_name), key: doc.file_id, name: doc.file_name };
  let text = (file ? message.caption : message.text) ?? '';
  const entities = file ? message.caption_entities : message.entities;
  let mentioned = false;
  // Telegram indexes entities in UTF-16 code units. Remove from right to left.
  for (const entity of [...(entities ?? [])].sort((a, b) => b.offset - a.offset)) {
    const token = text.slice(entity.offset, entity.offset + entity.length);
    const ownMention =
      entity.type === 'mention' &&
      bot.username &&
      token.toLowerCase() === '@' + bot.username.toLowerCase();
    if (ownMention || (entity.type === 'text_mention' && entity.user?.id === bot.id)) {
      mentioned = true;
      text = text.slice(0, entity.offset) + text.slice(entity.offset + entity.length);
    }
  }
  text = text.trim();
  if (!text && !file) return null;
  return {
    id: `${message.chat.id}:${message.message_id}`,
    senderId: String(message.from.id),
    chatId: String(message.chat.id),
    kind: dm ? 'dm' : 'group',
    mentioned,
    text,
    ...(file && { attachments: [file] }),
    chatName: dm ? message.from.first_name : message.chat.title,
    threadId: message.message_thread_id == null ? undefined : String(message.message_thread_id),
    replyData: { messageId: String(message.message_id) },
  };
}

type Update = { update_id: number; message?: TelegramMessage };

function incomingMessages(updates: Update[], bot: BotUser) {
  const messages: Incoming[] = [];
  const albums = new Map<string, Incoming>();
  for (const { message } of updates) {
    if (!message) continue;
    const incoming = normalize(message, bot);
    if (!incoming) continue;
    if (message.media_group_id && incoming.attachments) {
      const key = JSON.stringify([incoming.chatId, incoming.threadId, incoming.senderId, message.media_group_id]);
      const first = albums.get(key);
      if (first) {
        first.mentioned ||= incoming.mentioned;
        first.text = [first.text, incoming.text].filter(Boolean).join('\n');
        first.attachments!.push(...incoming.attachments);
        continue;
      }
      albums.set(key, incoming);
    }
    messages.push(incoming);
  }
  return messages.filter(message => message.kind === 'dm' || message.mentioned);
}

function botApi(fetcher: typeof fetch, token: string, signal: AbortSignal) {
  return async function api<T>(method: string, body: object, timeoutMs = 40000): Promise<T> {
    let status: number | undefined;
    let code: ReturnType<typeof diagnosticCodes>[number] | undefined;
    try {
      const response = await fetcher('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        redirect: 'error',
      });
      if (!response.ok) status = response.status;
      const envelope = (await response.json()) as { ok: boolean; result: T; description?: string };
      if (response.ok && envelope.ok) return envelope.result;
      // A repeated edit after an unconfirmed response has already delivered this view.
      if (
        method === 'editMessageText' &&
        response.status === 400 &&
        envelope.description?.startsWith('Bad Request: message is not modified')
      )
        return envelope.result;
    } catch (error) {
      // Fetch exceptions can include the bot token in the URL.
      [code] = diagnosticCodes(error);
    }
    throw Object.assign(new Error(`Telegram ${method} 失败`), { code, status });
  };
}

function topicTarget(message: Incoming) {
  return {
    chat_id: message.chatId,
    ...(message.threadId ? { message_thread_id: Number(message.threadId) } : {}),
  };
}

function replyTarget(message: Incoming) {
  return {
    ...topicTarget(message),
    reply_parameters: {
      message_id: Number(message.replyData?.messageId),
      allow_sending_without_reply: false,
    },
  };
}

function richProgress(view: ProgressView) {
  const details = view.details || view.title;
  // Bot API rich messages allow 32,768 Unicode characters, including nested blocks.
  const text = view.title + details + (view.answer ?? '');
  if (text.length > 32768 && [...text].length > 32768) return undefined;
  const panel = {
    type: 'details',
    summary: view.title,
    blocks: [{ type: 'paragraph', text: details }],
  };
  return { blocks: view.answer ? [{ type: 'paragraph', text: view.answer }, panel] : [panel] };
}

async function getBot(api: ReturnType<typeof botApi>) {
  const bot = await api<BotUser>('getMe', {});
  if (!Number.isSafeInteger(bot?.id) || !bot.username) throw new Error('Telegram 未返回机器人身份');
  return bot;
}

export function telegramAdapter(fetcher: typeof fetch = fetch): ChannelAdapter {
  return {
    async identify(credentials) {
      const api = botApi(fetcher, credential(credentials, 'token'), AbortSignal.timeout(15000));
      return String((await getBot(api)).id);
    },
    create(credentials, receive, status, identified) {
      const token = credential(credentials, 'token');
      const controller = new AbortController();
      const { signal } = controller;
      let poll: Promise<void> | undefined;
      let botId: number | undefined;
      const api = botApi(fetcher, token, signal);

      async function fileUrl(id: string, maxBytes?: number) {
        const file = await api<{ file_path?: string; file_size?: number }>('getFile', { file_id: id }, 5000);
        if (typeof file?.file_path !== 'string' || (maxBytes && (file.file_size ?? 0) > maxBytes)) return;
        if (!file.file_path.split('/').every(segment => /^[a-z0-9_][a-z0-9_.-]*$/i.test(segment))) return;
        const url = new URL('https://api.telegram.org');
        url.pathname = `/file/bot${token}/${file.file_path}`;
        return url.href;
      }

      async function updates(bot: BotUser) {
        let offset = 0;
        let backoff = 1000;
        while (!signal.aborted) {
          let stage: 'polling' | 'messages' = 'polling';
          try {
            const pollUpdates = (timeout: number) => api<Update[]>('getUpdates', {
              offset, timeout, allowed_updates: ['message'],
            });
            let result = await pollUpdates(25);
            if (result.some(update => update.message?.media_group_id)) {
              // shortcut: Telegram has no album-end event. Use durable buffering if late parts routinely split albums.
              await delay(800, undefined, { signal });
              const batch = await pollUpdates(0);
              if (batch.length > result.length) result = batch;
            }
            if (signal.aborted) return;
            status('online');
            backoff = 1000;
            stage = 'messages';
            for (const incoming of incomingMessages(result, bot)) {
              if (signal.aborted) return;
              await receive(incoming);
            }
            if (result.length) offset = result[result.length - 1].update_id + 1;
          } catch (error) {
            if (signal.aborted) return;
            status('error', { stage, codes: diagnosticCodes(error) });
            await delay(backoff, undefined, { signal }).catch(() => {});
            backoff = Math.min(backoff * 2, 30000);
          }
        }
      }
      return {
        async start() {
          status('connecting');
          try {
            const bot = await getBot(api);
            if (signal.aborted) return;
            identified?.(String(bot.id));
            botId = bot.id;
            poll = updates(bot);
          } catch (error) {
            if (!signal.aborted) {
              status('error', { stage: 'identity', codes: diagnosticCodes(error) });
              throw error;
            }
          }
        },
        async stop() {
          controller.abort();
          await poll;
        },
        async avatar() {
          if (botId === undefined || signal.aborted) return;
          const profile = await api<{ total_count: number; photos: { file_id: string; file_size?: number }[][] }>(
            'getUserProfilePhotos', { user_id: botId, limit: 1 }, 5000,
          );
          if (profile?.total_count === 0) return null;
          const photo = profile?.photos?.[0]?.find(({ file_id, file_size }) =>
            typeof file_id === 'string' && file_id && (file_size === undefined || file_size <= maxAvatarBytes),
          );
          if (!photo) return;
          const url = await fileUrl(photo.file_id, maxAvatarBytes);
          if (url) return downloadAvatar(fetcher, url, signal);
        },
        async downloadAttachment(_id, file) {
          return fetchAttachment(fetcher, await fileUrl(file.key), file, signal);
        },
        async typing(message) {
          await api('sendChatAction', { ...topicTarget(message), action: 'typing' }, 4000);
        },
        async startProgress(message, view) {
          const richMessage = richProgress(view);
          if (!richMessage) return undefined;
          const result = await api<{ message_id: number }>(
            'sendRichMessage',
            {
              ...replyTarget(message),
              rich_message: richMessage,
            },
            4000,
          );
          if (!result || !Number.isSafeInteger(result.message_id) || result.message_id <= 0)
            throw new Error('Telegram 未返回进度消息标识');
          return {
            messageId: String(result.message_id),
            chatId: message.chatId,
            threadId: message.threadId,
          };
        },
        async updateProgress(message, receipt, view) {
          const richMessage = richProgress(view);
          if (!richMessage || (receipt.chatId && receipt.chatId !== message.chatId)) return false;
          await api<void>(
            'editMessageText',
            {
              chat_id: message.chatId,
              message_id: Number(receipt.messageId),
              rich_message: richMessage,
            },
            4000,
          );
          return true;
        },
        async reply(message, text, delivery) {
          for (const chunk of textChunks(text, 4096, delivery)) {
            const result = await api<{ message_id: number }>('sendMessage', {
              ...replyTarget(message),
              text: chunk.text,
            });
            if (result?.message_id)
              delivery?.receipt?.({
                messageId: String(result.message_id),
                chatId: message.chatId,
                threadId: message.threadId,
              });
          }
        },
      };
    },
  };
}
