export type Channel = 'feishu' | 'dingtalk' | 'discord' | 'telegram';
export type Credentials = Record<string, string>;
export interface Incoming {
  id: string;
  chatId: string;
  senderId: string;
  kind: 'dm' | 'group';
  mentioned: boolean;
  text: string;
  threadId?: string;
  chatName?: string;
  /** Opaque reply routing data (may contain secrets). Never include in settings or logs. */
  replyData?: Record<string, string>;
}
export interface Delivery {
  sent: number;
  confirm(count: number): void;
}
export interface Transport {
  start(): Promise<void>;
  stop(): Promise<void>;
  reply(message: Incoming, text: string, delivery?: Delivery): Promise<void>;
}
export interface ChannelAdapter {
  identify?(credentials: Credentials): Promise<string>;
  create(
    credentials: Credentials,
    receive: (message: Incoming) => Promise<void>,
    status: (state: 'connecting' | 'online' | 'error') => void,
    identified?: (id: string) => void,
  ): Transport;
}
