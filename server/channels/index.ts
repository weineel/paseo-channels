import type { Channel, ChannelAdapter } from '../../shared/channel.ts';
import { feishu } from './feishu.ts';
import { dingtalkAdapter } from './dingtalk.ts';
import { discord } from './discord.ts';
import { telegramAdapter } from './telegram.ts';

export const adapters: Record<Channel, ChannelAdapter> = {
  feishu,
  dingtalk: dingtalkAdapter(),
  discord,
  telegram: telegramAdapter(),
};
