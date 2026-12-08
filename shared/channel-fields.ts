import type { Channel } from './channel.ts';

export interface CredentialField {
  key: string;
  label: string;
  secret: boolean;
}

export const channelLabels: Record<Channel, string> = {
  feishu: '飞书',
  dingtalk: '钉钉',
  discord: 'Discord',
  telegram: 'Telegram',
};

export const channelFields: Record<Channel, CredentialField[]> = {
  feishu: [
    { key: 'appId', label: 'App ID', secret: false },
    { key: 'appSecret', label: 'App Secret', secret: true },
  ],
  dingtalk: [
    { key: 'clientId', label: 'Client ID', secret: false },
    { key: 'clientSecret', label: 'Client Secret', secret: true },
  ],
  discord: [{ key: 'token', label: 'Bot Token', secret: true }],
  telegram: [{ key: 'token', label: 'Bot Token', secret: true }],
};
