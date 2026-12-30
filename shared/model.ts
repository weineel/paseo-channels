import { z } from 'zod';

const id = z.string().min(1);
export const channel = z.enum(['feishu', 'dingtalk', 'discord', 'telegram']);
export const launch = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('profile'), profileId: id }),
  z.object({
    kind: z.literal('provider'),
    provider: id,
    model: id,
    mode: id.optional(),
    thinking: id.optional(),
    systemPrompt: z.string().optional(),
  }),
]);
export const route = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), agentId: id, share: z.boolean() }),
  z.object({ kind: z.literal('workspace'), workspaceId: id, launch }),
  z.object({ kind: z.literal('project'), projectId: id, baseBranch: id.optional(), launch }),
]);
export const group = z.object({
  chatId: id,
  members: z.array(id),
  accessMode: z.enum(['allowlist', 'blocklist']).optional(),
  separateThreads: z.boolean(),
  route: route.optional(),
});
export const feishuReceiptEmojis = [
  { value: 'Typing', label: '⌨️ 打字' },
  { value: 'OK', label: '👌 OK' },
  { value: 'THINKING', label: '🤔 思考' },
] as const;
export const defaultFeishuReceiptEmoji = feishuReceiptEmojis[0].value;
export const defaultFeishuReceiptFeedback = 'reaction';
export const defaultFeedbackSettings = {
  progressEnabled: true,
  answerPlacement: 'progress',
  progressDetail: 'tools',
  removeStartReceipt: true,
  completionReaction: true,
} as const;
export const connection = z.object({
  id,
  channel,
  name: id,
  enabled: z.boolean(),
  progressEnabled: z.boolean().optional(),
  answerPlacement: z.enum(['progress', 'reply']).optional(),
  progressDetail: z.enum(['stages', 'tools']).optional(),
  cardTemplateId: id.optional(),
  receiptFeedback: z.enum(['reaction', 'text', 'off']).optional(),
  receiptEmoji: z.enum(feishuReceiptEmojis.map((emoji) => emoji.value)).optional(),
  removeStartReceipt: z.boolean().optional(),
  completionReaction: z.boolean().optional(),
  receiveAttachments: z.boolean().optional(),
  feishuPrivateAccess: z.literal('platform').optional(),
  route: route.optional(),
  groups: z.array(group),
  dmOverrides: z.array(z.object({ senderId: id, route })).default([]),
});
export type Route = z.infer<typeof route>;
export type Launch = z.infer<typeof launch>;
export type Connection = z.infer<typeof connection>;
export const connectionErrorCode = z.union([
  z.int().positive(),
  z.enum([
    'MODULE_NOT_FOUND',
    'ERR_REQUIRE_ESM',
    'ERR_MODULE_NOT_FOUND',
    'ETIMEDOUT',
    'ECONNABORTED',
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ERR_BAD_REQUEST',
    'ERR_BAD_RESPONSE',
    'CERT_HAS_EXPIRED',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'TokenInvalid',
    'InvalidIntents',
    'DisallowedIntents',
  ]),
]);
const connectionError = z.object({
  stage: z.enum(['sdk', 'identity', 'socket', 'polling', 'messages', 'startup']),
  codes: z.array(connectionErrorCode),
});
export type ConnectionError = z.infer<typeof connectionError>;
export const connectionAvatar = z.union([
  z.url({ protocol: /^https$/, abort: true }).refine((value) => {
    const { username, password } = new URL(value);
    return !username && !password;
  }),
  z.string().max(Math.ceil((256 * 1024) / 3) * 4 + 'data:image/jpeg;base64,'.length)
    .regex(/^data:image\/(?:jpeg|png|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
]);
export const publicConnection = connection.extend({
  revision: z.string(),
  owner: z.string().nullable(),
  hasCredentials: z.boolean(),
  avatarUrl: connectionAvatar.optional(),
  lastUnconfirmed: z.number().optional(),
  needsRouteReview: z.boolean().optional(),
  dispatchBlocked: z.boolean().optional(),
  status: z.enum(['disabled', 'connecting', 'online', 'error']),
  connectionError: connectionError.optional(),
});
export type PublicConnection = z.infer<typeof publicConnection>;
const named = z.object({ id, name: z.string() });
export const catalog = z.object({
  agents: z.array(named.extend({ workspace: z.string(), summary: z.string() })),
  workspaces: z.array(named),
  projects: z.array(named.extend({ git: z.boolean() })),
  profiles: z.array(named.extend({ summary: z.string() })),
  providers: z.array(named),
});
export const options = z.object({
  models: z.array(named.extend({ thinking: z.array(named) })),
  modes: z.array(named),
});
export type Catalog = z.infer<typeof catalog>;
export type Options = z.infer<typeof options>;
