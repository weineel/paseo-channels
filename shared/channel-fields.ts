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

// A stable field identifies the bot across secret rotations. A rotating credential
// only identifies identical tokens; its replacement must be verified by the adapter.
export const credentialIdentity: Record<Channel, { kind: 'stable' | 'rotating'; field: string }> = {
  feishu: { kind: 'stable', field: 'appId' },
  dingtalk: { kind: 'stable', field: 'clientId' },
  discord: { kind: 'rotating', field: 'token' },
  telegram: { kind: 'rotating', field: 'token' },
};

export const botCreationUrls: Record<Channel, string> = {
  feishu: 'https://open.feishu.cn/app',
  dingtalk: 'https://open-dev.dingtalk.com/',
  telegram: 'https://t.me/BotFather',
  discord: 'https://discord.com/developers/applications',
};
