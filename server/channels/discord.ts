import { loadSdk } from './sdk.ts';
import type { Client } from 'discord.js';
import type { ChannelAdapter, Incoming } from '../../shared/channel.ts';
import { credential, replyBatch, replyKey, textChunks } from './common.ts';

interface MessageCreate {
  id: string;
  channel_id: string;
  guild_id?: string;
  webhook_id?: string;
  content: string;
  author: { id: string; bot?: boolean; username: string };
  mentions: { id: string }[];
}

export function discordMessage(data: MessageCreate, botId: string): Incoming | null {
  if (data.author.bot || data.author.id === botId || data.webhook_id || !data.content) return null;
  const mentioned = data.mentions.some((user) => user.id === botId);
  if (data.guild_id && !mentioned) return null;
  const text = data.content
    .replace(/<@!?(\d+)>/g, (mention, id) => (id === botId ? '' : mention))
    .trim();
  if (!text) return null;
  return {
    id: data.id,
    chatId: data.channel_id,
    senderId: data.author.id,
    kind: data.guild_id ? 'group' : 'dm',
    mentioned,
    text,
    chatName: data.guild_id ? undefined : data.author.username,
  };
}

export function discordReply(message: Incoming, content: string, batch: string, index: number) {
  return {
    content,
    nonce: replyKey(message.id, batch, index),
    enforce_nonce: true,
    message_reference: { message_id: message.id, fail_if_not_exists: true },
    allowed_mentions: { parse: [], replied_user: false },
  };
}

export const discord: ChannelAdapter = {
  async identify(credentials) {
    const token = credential(credentials, 'token');
    try {
      const response = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { authorization: 'Bot ' + token },
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
      if (response.ok) {
        const bot = (await response.json()) as { id: string; bot?: boolean };
        if (bot.bot && typeof bot.id === 'string' && /^\d+$/.test(bot.id)) return bot.id;
      }
    } catch {
      /* Only disclose the operation, not the request with its token. */
    }
    throw new Error('Discord 机器人身份验证失败');
  },
  create(credentials, receive, status, identified) {
    const token = credential(credentials, 'token');
    let client: Client | undefined;
    let stopped = false;
    let botId: string | undefined;
    return {
      async start() {
        status('connecting');
        try {
          const { Client, GatewayIntentBits, Events } =
            loadSdk<typeof import('discord.js')>('discord.js');
          if (stopped) return;
          const gateway = new Client({
            intents: [
              GatewayIntentBits.Guilds,
              GatewayIntentBits.GuildMessages,
              GatewayIntentBits.DirectMessages,
            ],
          });
          client = gateway;
          function bindIdentity(id: string) {
            if (stopped || botId === id) return;
            try {
              identified?.(id);
              botId = id;
            } catch {
              stopped = true;
              status('error');
              void gateway.destroy().catch(() => {});
            }
          }
          gateway.on(Events.ClientReady, (ready) => {
            bindIdentity(ready.user.id);
            if (!stopped) status('online');
          });
          gateway.on(Events.ShardResume, () => {
            if (!stopped) status('online');
          });
          gateway.on(Events.ShardReconnecting, () => {
            if (!stopped) status('connecting');
          });
          gateway.on(Events.Error, () => {
            if (!stopped) status('error');
          });
          gateway.on(Events.ShardError, () => {
            if (!stopped) status('error');
          });
          gateway.on(Events.Raw, (packet) => {
            if (stopped) return;
            if (packet.t === 'READY') {
              bindIdentity(packet.d.user.id);
              return;
            }
            if (packet.t !== 'MESSAGE_CREATE' || !botId) return;
            const msg = discordMessage(packet.d, botId);
            if (!msg) return;
            const channel = gateway.channels.cache.get(msg.chatId);
            if (channel && 'name' in channel && channel.name) msg.chatName = channel.name;
            void receive(msg).catch(() => {
              if (!stopped) status('error');
            });
          });
          await gateway.login(token);
        } catch {
          if (!stopped) {
            status('error');
            throw new Error('Discord 连接失败，请检查机器人令牌和网络');
          }
        }
      },
      async stop() {
        stopped = true;
        await client?.destroy();
      },
      async reply(message, text, delivery) {
        if (!client || stopped) throw new Error('Discord 连接已停止');
        try {
          const batch = replyBatch(text, delivery);
          for (const chunk of textChunks(text, 2000, delivery)) {
            await client.rest.post(`/channels/${message.chatId}/messages`, {
              body: discordReply(message, chunk.text, batch, chunk.index),
            });
          }
        } catch {
          throw new Error('Discord 回复失败，请检查频道权限和原消息状态');
        }
      },
    };
  },
};
