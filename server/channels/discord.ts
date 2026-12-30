import { loadSdk } from './sdk.ts';
import type { Client, InteractionReplyOptions } from 'discord.js';
import type { ChannelAdapter, Incoming } from '../../shared/channel.ts';
import { ActionError } from '../errors.ts';
import { attachmentType, fetchAttachment } from './attachment-download.ts';
import { trustedMediaUrl } from './avatar.ts';
import { credential, diagnosticCodes, replyBatch, replyKey, textChunks } from './common.ts';

const progressButtonPrefix = 'paseo:progress:';

interface MessageCreate {
  id: string;
  channel_id: string;
  guild_id?: string;
  webhook_id?: string;
  content: string;
  attachments?: { id: string; url: string; filename: string; content_type?: string }[];
  author: { id: string; bot?: boolean; username: string };
  mentions: { id: string }[];
}

export function discordMessage(data: MessageCreate, botId: string): Incoming | null {
  if (data.author.bot || data.author.id === botId || data.webhook_id) return null;
  const mentioned = data.mentions.some((user) => user.id === botId);
  if (data.guild_id && !mentioned) return null;
  const attachments = data.attachments?.map(file => ({
    type: attachmentType(file.content_type, file.filename),
    key: file.id, name: file.filename, url: file.url,
  }));
  const text = (data.content ?? '')
    .replace(/<@!?(\d+)>/g, (mention, id) => (id === botId ? '' : mention))
    .trim();
  if (!text && !attachments?.length) return null;
  return {
    id: data.id,
    chatId: data.channel_id,
    senderId: data.author.id,
    kind: data.guild_id ? 'group' : 'dm',
    mentioned,
    text,
    ...(attachments?.length && { attachments }),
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
  create(credentials, receive, status, identified, lookupProgress) {
    const token = credential(credentials, 'token');
    let client: Client | undefined;
    let readyUser: Client['user'] | undefined;
    const controller = new AbortController();
    let stopped = false;
    let botId: string | undefined;
    return {
      async start() {
        status('connecting');
        let stage: 'sdk' | 'socket' = 'sdk';
        try {
          const { Client, GatewayIntentBits, Events, MessageFlags } =
            loadSdk<typeof import('discord.js')>('discord.js');
          if (stopped) return;
          stage = 'socket';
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
              status('error', { stage: 'identity', codes: [] });
              void gateway.destroy().catch(() => {});
            }
          }
          gateway.on(Events.ClientReady, (ready) => {
            bindIdentity(ready.user.id);
            if (!stopped) {
              readyUser = ready.user;
              status('online');
            }
          });
          gateway.on(Events.ShardResume, () => {
            if (!stopped) status('online');
          });
          gateway.on(Events.ShardReconnecting, () => {
            if (!stopped) status('connecting');
          });
          gateway.on(Events.Error, (error) => {
            if (!stopped) status('error', { stage: 'socket', codes: diagnosticCodes(error) });
          });
          gateway.on(Events.ShardError, (error) => {
            if (!stopped) status('error', { stage: 'socket', codes: diagnosticCodes(error) });
          });
          gateway.on(Events.InteractionCreate, async (interaction) => {
            if (
              stopped ||
              !interaction.isButton() ||
              !interaction.customId.startsWith(progressButtonPrefix)
            )
              return;
            const sourceId = interaction.customId.slice(progressButtonPrefix.length);
            if (!botId || interaction.message.author.id !== botId) return;
            try {
              const details = lookupProgress?.(interaction.channelId, sourceId, interaction.message.id);
              for (const chunk of textChunks(details || '此请求的进度记录已不可用。', 2000)) {
                const response = {
                  content: chunk.text,
                  flags: MessageFlags.Ephemeral,
                  allowedMentions: { parse: [] },
                } satisfies InteractionReplyOptions;
                if (chunk.index === 0) await interaction.reply(response);
                else await interaction.followUp(response);
              }
            } catch {
              // An expired interaction is local to its click and has no bearing on the gateway session.
            }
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
              if (!stopped) status('error', { stage: 'messages', codes: [] });
            });
          });
          await gateway.login(token);
        } catch (error) {
          if (!stopped) {
            const codes = diagnosticCodes(error);
            status('error', { stage: codes.includes('TokenInvalid') ? 'identity' : stage, codes });
            throw new Error('Discord 连接失败，请检查机器人令牌和网络');
          }
        }
      },
      async stop() {
        controller.abort();
        stopped = true;
        await client?.destroy();
      },
      async downloadAttachment(id, file) {
        const { signal } = controller;
        const original = trustedMediaUrl(file.url, ['cdn.discordapp.com']);
        if (!original) throw new ActionError('附件下载地址无效。');
        const url = new URL(original);
        const path = /^\/attachments\/(\d+)\/(\d+)\//.exec(url.pathname);
        if (!path || path[2] !== file.key || !/^\d+$/.test(id)) throw new ActionError('附件标识无效。');
        if (parseInt(url.searchParams.get('ex') ?? '', 16) * 1000 <= Date.now() + 5000) {
          const response = await fetch('https://discord.com/api/v10/channels/' + path[1] + '/messages/' + id, {
            headers: { authorization: 'Bot ' + token }, redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          });
          if (!response.ok) throw new ActionError('无法刷新 Discord 附件，请重新发送。');
          const message = await response.json() as MessageCreate;
          const fresh = message.attachments?.find(item => item.id === file.key);
          return fetchAttachment(fetch, trustedMediaUrl(fresh?.url, ['cdn.discordapp.com']), file, signal);
        }
        return fetchAttachment(fetch, url.href, file, signal);
      },
      async avatar() {
        const user = client?.user ?? readyUser;
        if (stopped || !user || user.id !== botId) return;
        const avatar = user.avatarURL?.({ extension: 'png', forceStatic: true, size: 64 });
        return avatar === null ? null : trustedMediaUrl(avatar, ['cdn.discordapp.com']);
      },
      async typing(message) {
        if (!client || stopped) return;
        await client.rest.post(`/channels/${message.chatId}/typing`);
      },
      async startProgress(message, view) {
        if (!client || stopped) throw new Error('Discord 连接已停止');
        const result = (await client.rest.post(`/channels/${message.chatId}/messages`, {
          body: {
            ...discordReply(message, view.title, 'progress', 0),
            components: [
              {
                type: 1,
                components: [
                  { type: 2, style: 2, custom_id: progressButtonPrefix + message.id, label: '查看进度' },
                ],
              },
            ],
          },
        })) as { id?: string };
        if (!result.id) throw new Error('Discord 未返回进度消息 ID');
        return { messageId: result.id, chatId: message.chatId, parentId: message.id };
      },
      async updateProgress(message, receipt, view) {
        if (!client || stopped) throw new Error('Discord 连接已停止');
        if (receipt.chatId !== message.chatId || receipt.parentId !== message.id) return false;
        const content = view.answer === undefined ? view.title : `${view.title}\n\n${view.answer}`;
        if (content.length > 2000) return false;
        const result = (await client.rest.patch(
          `/channels/${message.chatId}/messages/${receipt.messageId}`,
          { body: { content, allowed_mentions: { parse: [], replied_user: false } } },
        )) as { id?: string };
        return result.id === receipt.messageId;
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
