import type { ConnectionError } from './model.ts';

export type Channel = 'feishu' | 'dingtalk' | 'discord' | 'telegram';
export type Credentials = Record<string, string>;
export interface MessageAttachment {
  type: 'image' | 'file';
  key: string;
  name?: string;
  /** Signed download URL. Never include in logs or prompts. */
  url?: string;
}
export interface AttachmentContent {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}
export interface Incoming {
  id: string;
  chatId: string;
  senderId: string;
  kind: 'dm' | 'group';
  mentioned: boolean;
  text: string;
  /** Message creation time in Unix milliseconds, when provided by the platform. */
  sentAt?: number;
  threadId?: string;
  rootId?: string;
  parentId?: string;
  attachments?: MessageAttachment[];
  chatName?: string;
  /** Opaque reply routing data (may contain secrets). Never include in settings or logs. */
  replyData?: Record<string, string>;
}
export interface HistoryQuery {
  pageToken?: string;
  preview?: boolean;
}
export interface HistoryMessage {
  id: string;
  text: string;
  createdAt?: number;
  sender?: string;
}
export interface HistoryResult {
  root?: { id: string; attachments: MessageAttachment[] };
  status: 'ok' | 'partial' | 'permission' | 'unavailable';
  messages: HistoryMessage[];
  nextPageToken?: string;
}
export type ReplyStage = 'notice' | 'permission' | 'answer';
export interface ReplyReceipt {
  messageId: string;
  parentId?: string;
  chatId?: string;
  threadId?: string;
}
export const maxProgressSources = 8;

export interface ProgressToolCall {
  title: string;
  status: string;
  detail?: string;
  sources?: { title: string; url: string }[];
}
export interface ProgressToolCalls {
  calls: ProgressToolCall[];
  omitted: number;
  activeTitle?: string;
}
export type ProgressTimelineItem =
  | { type: 'text'; text: string }
  | { type: 'tool'; call: ProgressToolCall };

export interface ProgressView {
  title: string;
  details: string;
  toolCalls?: ProgressToolCalls;
  timeline?: ProgressTimelineItem[];
  answer?: string;
}
export type LookupProgress = (
  chatId: string,
  sourceMessageId: string,
  progressMessageId: string,
) => string | undefined;
export interface Delivery {
  sent: number;
  stage?: ReplyStage;
  assertCurrent?(): void;
  receipt?(value: ReplyReceipt): void;
  confirm(count: number): void;
}
export interface Transport {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** A credential-free image source, null when absent, or undefined when unavailable. */
  avatar?(group?: { chatId: string; robotCode?: string }): Promise<string | null | undefined>;
  /** Optional lookup of the display name for a group or direct conversation. */
  chatName?(
    chat: { kind: 'group'; chatId: string } | { kind: 'dm'; chatId: string; senderId: string },
  ): Promise<string | undefined>;
  /** Optional display name lookup for a sender, regardless of conversation kind. */
  senderName?(senderId: string): Promise<string | undefined>;
  downloadAttachment?(messageId: string, file: MessageAttachment, signal?: AbortSignal): Promise<AttachmentContent>;
  readAttachments?(message: Incoming, messageId: string): Promise<MessageAttachment[]>;
  readHistory?(message: Incoming, query?: HistoryQuery): Promise<HistoryResult>;
  acknowledge?(
    message: Incoming,
    emoji: string,
    assertCurrent?: () => void,
  ): Promise<{ reactionId: string }>;
  removeReaction?(message: Incoming, reactionId: string): Promise<void>;
  removeNotice?(message: Incoming, receipt: ReplyReceipt): Promise<void>;
  typing?(message: Incoming): Promise<void>;
  startProgress?(message: Incoming, view: ProgressView, cardTemplateId?: string): Promise<ReplyReceipt | undefined>;
  updateProgress?(message: Incoming, receipt: ReplyReceipt, view: ProgressView): Promise<boolean>;
  reply(message: Incoming, text: string, delivery?: Delivery): Promise<void>;
}
export interface ChannelAdapter {
  identify?(credentials: Credentials): Promise<string>;
  create(
    credentials: Credentials,
    receive: (message: Incoming) => Promise<void>,
    status: (state: 'connecting' | 'online' | 'error', error?: ConnectionError) => void,
    identified?: (id: string) => void,
    lookupProgress?: LookupProgress,
  ): Transport;
}
