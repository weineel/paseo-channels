import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';
import { catalog, connection, options, publicConnection } from './model.ts';
const empty = z.object({});
const byId = z.object({ id: z.string().min(1) });
export const listRpc = defineRpc({
  name: 'connections.list',
  input: empty,
  output: z.array(publicConnection),
});
export const saveRpc = defineRpc({
  name: 'connections.save',
  input: z.object({
    connection,
    expectedRevision: z.string().nullable(),
    credentials: z.record(z.string(), z.string()).optional(),
  }),
  output: z.object({ connection: publicConnection.optional() }),
});
export const removeRpc = defineRpc({
  name: 'connections.remove',
  input: byId.extend({ expectedRevision: z.string() }),
  output: empty,
});
export const pairRpc = defineRpc({
  name: 'connections.pair',
  input: byId,
  output: z.object({ code: z.string(), expiresAt: z.number() }),
});
export const ownerNameRpc = defineRpc({
  name: 'connections.owner-name',
  input: byId,
  output: z.object({ owner: z.object({ id: z.string(), name: z.string() }).optional() }),
});
export const feishuPermissionRpc = defineRpc({
  name: 'connections.feishu-permissions',
  input: byId,
  output: z.object({ url: z.url() }),
});
export const catalogRpc = defineRpc({ name: 'paseo.catalog', input: empty, output: catalog });
export const optionsRpc = defineRpc({
  name: 'paseo.options',
  input: z.object({
    provider: z.string(),
    workspaceId: z.string().optional(),
    projectId: z.string().optional(),
  }),
  output: options,
});
export const branchesRpc = defineRpc({
  name: 'paseo.branches',
  input: z.object({ projectId: z.string() }),
  output: z.array(z.string()),
});
export const discoveriesRpc = defineRpc({
  name: 'connections.discoveries',
  input: byId.extend({ includeConfigured: z.boolean().optional() }),
  output: z.array(z.object({ chatId: z.string(), name: z.string(), senderId: z.string().optional() })),
});
export const recentSendersRpc = defineRpc({
  name: 'connections.recent-senders',
  input: byId.extend({ includeNames: z.boolean().optional() }),
  output: z.array(z.object({ senderId: z.string(), name: z.string().optional(), seenAt: z.number() })),
});

export const botCreation = defineSubscription({
  name: 'bots.create',
  input: z.object({ channel: z.enum(['telegram', 'feishu']), name: z.string() }),
  event: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('code'), image: z.string().startsWith('data:image/gif;base64,'), url: z.url() }),
    z.object({ kind: z.literal('credentials'), appId: z.string().trim().min(1), appSecret: z.string().trim().min(1) }),
    z.object({ kind: z.literal('error'), reason: z.enum(['expired', 'denied', 'failed', 'credentialsUnavailable']) }),
  ]),
});
