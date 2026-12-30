import { join } from 'node:path';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { Bridge } from '../../server/bridge.ts';
import { PaseoHost } from '../../server/paseo.ts';
import { Store } from '../../server/store.ts';
import { feishuHistoryTool, feishuRootAttachmentTool } from '../../server/history-tool.ts';
import type { ChannelAdapter, HistoryQuery, Incoming } from '../../shared/channel.ts';

const configureRpc = defineRpc({
  name: 'fixture.configure',
  input: z.object({ projectId: z.string(), groupMarker: z.string(), topicMarker: z.string(), fileMarker: z.string(), separateThreads: z.boolean() }),
  output: z.object({}),
});
const sendRpc = defineRpc({
  name: 'fixture.send',
  input: z.object({ id: z.string(), text: z.string(), threadId: z.string().optional() }),
  output: z.object({}),
});
const observeRpc = defineRpc({
  name: 'fixture.observe',
  input: z.object({}),
  output: z.object({
    reads: z.array(z.object({ id: z.string(), chatId: z.string(), threadId: z.string().optional(), preview: z.boolean() })),
    answers: z.record(z.string(), z.string()),
    replies: z.array(z.object({ id: z.string(), threadId: z.string().optional() })),
    pending: z.number(),
    toolCalls: z.array(z.object({ turnKnown: z.boolean(), result: z.string().optional() })),
  }),
});

export default function contribute(server: PluginServerContext) {
  const home = process.env.PASEO_HOME!;
  const store = new Store(join(home, 'fixture-feishu-data'));
  const host = new PaseoHost({ home });
  const answers: Record<string, string> = {};
  const replies: Array<{ id: string; threadId?: string }> = [];
  const reads: Array<{ id: string; chatId: string; threadId?: string; preview: boolean }> = [];
  const toolCalls: Array<{ turnKnown: boolean; result?: string }> = [];
  let configured: z.output<typeof configureRpc.input> | undefined;
  let receive: ((message: Incoming) => Promise<void>) | undefined;
  const root = { id: 'om_topic_root', attachments: [{ type: 'file' as const, key: 'fixture_key', name: 'report.txt' }] };
  const adapter: ChannelAdapter = {
    create(_credentials, onReceive, status) {
      receive = onReceive;
      return {
        async start() { status('online'); },
        async stop() {},
        async readAttachments() { return root.attachments; },
        async downloadAttachment(id, file) {
          if (!configured || id !== root.id || file.key !== 'fixture_key') throw new Error('unexpected attachment');
          return { fileName: 'report.txt', mimeType: 'text/plain', bytes: Buffer.from(configured.fileMarker) };
        },
        async readHistory(message: Incoming, query?: HistoryQuery) {
          reads.push({ id: message.id, chatId: message.chatId, threadId: message.threadId, preview: query?.preview === true });
          if (!configured) return { status: 'ok', messages: [] };
          return {
            status: 'ok',
            root: message.threadId ? root : undefined,
            messages: [{
              id: message.threadId ? 'om_topic_root' : 'om_group_previous',
              text: `标记 ${message.threadId ? configured.topicMarker : configured.groupMarker}`,
            }],
          };
        },
        async reply(message, text, delivery) {
          if (delivery?.stage === 'answer') {
            replies.push({ id: message.id, threadId: message.threadId });
            answers[message.id] = text;
          }
        },
      };
    },
  };
  const bridge = new Bridge(store, host, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  const historyTool = feishuHistoryTool(bridge);
  const removeOpenHook = server.addHook('agent.open.before', async ({ request }) => {
    if (request.purpose === 'interactive' && !request.background) {
      return { ...request, tools: [...request.tools, feishuRootAttachmentTool(bridge), {
        ...historyTool,
        async execute(input, context) {
          const { requestKey } = input as { requestKey: string };
          const observed: { turnKnown: boolean; result?: string } = {
            turnKnown: Boolean(store.pendingHistoryJob(context.agent.id, requestKey)?.turnId),
          };
          toolCalls.push(observed);
          const result = await historyTool.execute(input, context);
          observed.result = result.text;
          return result;
        },
      }] };
    }
  });
  server.handle(configureRpc, async (config) => {
    configured = config;
    await bridge.save({
      id: 'synthetic-bot',
      channel: 'feishu',
      name: 'Synthetic Feishu history',
      enabled: true,
      groups: [{ chatId: 'oc_fixture', members: [], separateThreads: config.separateThreads }],
      dmOverrides: [],
      route: { kind: 'project', projectId: config.projectId, launch: { kind: 'profile', profileId: 'test-profile' } },
      progressEnabled: false,
      receiptFeedback: 'off',
      completionReaction: false,
    }, { appId: 'cli_synthetic', appSecret: 'synthetic' }, null);
    store.accept('synthetic-bot', {
      id: 'om_pair', kind: 'dm', chatId: 'oc_private', senderId: 'ou_owner', mentioned: false,
      text: store.pair('synthetic-bot').code,
    });
    return {};
  });
  server.handle(sendRpc, async ({ id, text, threadId }) => {
    if (!receive) throw new Error('The fixture connection is unavailable');
    await receive({ id, text, threadId, kind: 'group', chatId: 'oc_fixture', senderId: 'ou_owner', mentioned: true });
    return {};
  });
  server.handle(observeRpc, () => ({ reads, answers, replies, toolCalls, pending: store.pending().length }));
  void bridge.start();

  return async () => {
    removeOpenHook();
    try {
      await Promise.all([bridge.stop(), host.close()]);
    } finally {
      store.close();
    }
  };
}
