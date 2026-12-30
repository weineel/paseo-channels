import type { PluginServerContext } from '@getpaseo/plugin/server';
import {
  branchesRpc,
  botCreation,
  catalogRpc,
  discoveriesRpc,
  feishuPermissionRpc,
  listRpc,
  optionsRpc,
  ownerNameRpc,
  pairRpc,
  recentSendersRpc,
  removeRpc,
  saveRpc,
} from './shared/rpc.ts';
import { loadSdk } from './server/channels/sdk.ts';
import { createBot } from './server/create-bot.ts';
import { Store } from './server/store.ts';
import { Bridge } from './server/bridge.ts';
import { adapters } from './server/channels/index.ts';
import { PaseoHost } from './server/paseo.ts';
import { feishuHistoryTool, feishuRootAttachmentTool } from './server/history-tool.ts';
import { dataDirectory, paseoHome } from './server/data.ts';

export default function contribute(server: PluginServerContext) {
  const store = new Store(dataDirectory(paseoHome));
  const host = new PaseoHost({
    home: paseoHome,
    wasCanceled: (agentId, turnId) => store.wasCanceled(agentId, turnId),
  });
  const bridge = new Bridge(store, host, adapters);
  server.handle(botCreation, (input, context) => createBot(input, context, options =>
    loadSdk<typeof import('@larksuiteoapi/node-sdk')>('@larksuiteoapi/node-sdk').registerApp(options),
  ));
  server.handle(listRpc, () => bridge.list());
  server.handle(discoveriesRpc, ({ id, includeConfigured }) => bridge.discoveries(id, includeConfigured));
  server.handle(recentSendersRpc, ({ id, includeNames }) => bridge.recentSenders(id, includeNames));
  server.handle(ownerNameRpc, async ({ id }) => ({ owner: await bridge.ownerName(id) }));
  server.handle(feishuPermissionRpc, ({ id }) => ({ url: bridge.feishuPermissionUrl(id) }));
  server.handle(pairRpc, ({ id }) => store.pair(id));
  server.handle(saveRpc, async (input) => ({
    connection: await bridge.save(input.connection, input.credentials, input.expectedRevision),
  }));
  server.handle(removeRpc, async (input) => {
    await bridge.remove(input.id, input.expectedRevision);
    return {};
  });
  server.handle(catalogRpc, () => host.catalog());
  server.handle(optionsRpc, ({ provider, workspaceId, projectId }) =>
    host.options(provider, workspaceId, projectId),
  );
  server.handle(branchesRpc, ({ projectId }) => host.branches(projectId));
  const historyTool = feishuHistoryTool(bridge);
  const attachmentTool = feishuRootAttachmentTool(bridge);
  const removeOpenHook = server.addHook('agent.open.before', async ({ request }) => {
    if (request.purpose === 'interactive' && !request.background) {
      return { ...request, tools: [...request.tools, historyTool, attachmentTool] };
    }
  });
  const removeTurnHook = server.addHook('agent.turn.after', async ({ agent, turnId, outcome }) => {
    if (turnId && outcome.kind === 'canceled') store.recordCanceled(agent.id, turnId);
  });
  void bridge.start();
  return async () => {
    removeOpenHook();
    removeTurnHook();
    try {
      await Promise.all([bridge.stop(), host.close()]);
    } finally {
      store.close();
    }
  };
}
