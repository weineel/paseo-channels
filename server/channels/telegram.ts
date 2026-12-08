import { setTimeout as delay } from 'node:timers/promises';
import type { ChannelAdapter, Incoming } from '../../shared/channel.ts';
import { credential, textChunks } from './common.ts';

interface BotUser {
  id: number;
  username?: string;
  is_bot?: boolean;
  first_name?: string;
}
interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: BotUser;
  sender_chat?: unknown;
  chat: { id: number; type: string; title?: string };
  text?: string;
  entities?: { type: string; offset: number; length: number; user?: BotUser }[];
}

function normalize(message: TelegramMessage, bot: BotUser): Incoming | null {
  if (!message.text || !message.from || message.from.is_bot || message.sender_chat) return null;
  const dm = message.chat.type === 'private';
  if (!dm && !['group', 'supergroup'].includes(message.chat.type)) return null;
  let text = message.text;
  let mentioned = false;
  // Telegram indexes entities in UTF-16 code units. Remove from right to left.
  for (const entity of [...(message.entities ?? [])].sort((a, b) => b.offset - a.offset)) {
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
  if ((!dm && !mentioned) || !text) return null;
  return {
    id: `${message.chat.id}:${message.message_id}`,
    senderId: String(message.from.id),
    chatId: String(message.chat.id),
    kind: dm ? 'dm' : 'group',
    mentioned,
    text,
    chatName: dm ? message.from.first_name : message.chat.title,
    threadId: message.message_thread_id == null ? undefined : String(message.message_thread_id),
    replyData: { messageId: String(message.message_id) },
  };
}

function botApi(fetcher: typeof fetch, token: string, signal: AbortSignal) {
  return async function api<T>(method: string, body: object): Promise<T> {
    try {
      const response = await fetcher('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(40000)]),
        redirect: 'error',
      });
      const envelope = (await response.json()) as { ok: boolean; result: T };
      if (response.ok && envelope.ok) return envelope.result;
    } catch {
      /* Fetch exceptions can include the bot token in the URL. */
    }
    throw new Error(`Telegram ${method} 失败`);
  };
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
      const api = botApi(fetcher, token, signal);

      async function updates(bot: BotUser) {
        let offset = 0;
        let backoff = 1000;
        while (!signal.aborted) {
          try {
            const result = await api<{ update_id: number; message?: TelegramMessage }[]>('getUpdates', {
              offset,
              timeout: 25,
              allowed_updates: ['message'],
            });
            if (signal.aborted) return;
            status('online');
            backoff = 1000;
            for (const update of result) {
              if (signal.aborted) return;
              const incoming = update.message && normalize(update.message, bot);
              if (incoming) await receive(incoming);
              offset = update.update_id + 1;
            }
          } catch {
            if (signal.aborted) return;
            status('error');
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
            poll = updates(bot);
          } catch (error) {
            if (!signal.aborted) {
              status('error');
              throw error;
            }
          }
        },
        async stop() {
          controller.abort();
          await poll;
        },
        async reply(message, text, delivery) {
          for (const chunk of textChunks(text, 4096, delivery)) {
            await api('sendMessage', {
              chat_id: message.chatId,
              text: chunk.text,
              ...(message.threadId ? { message_thread_id: Number(message.threadId) } : {}),
              reply_parameters: {
                message_id: Number(message.replyData?.messageId),
                allow_sending_without_reply: false,
              },
            });
          }
        },
      };
    },
  };
}
