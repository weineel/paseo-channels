import type { PluginServerContext } from '@getpaseo/plugin/server';
import {
  branchesRpc,
  catalogRpc,
  discoveriesRpc,
  listRpc,
  optionsRpc,
  pairRpc,
  recentSendersRpc,
  removeRpc,
  saveRpc,
} from './shared/rpc.ts';
import { Store } from './server/store.ts';
import { Bridge } from './server/bridge.ts';
import { adapters } from './server/channels/index.ts';
import { PaseoHost } from './server/paseo.ts';
import { dataDirectory, paseoHome } from './server/data.ts';

export default function contribute(server: PluginServerContext) {
  const store = new Store(dataDirectory(paseoHome));
  const host = new PaseoHost({
    home: paseoHome,
    wasCanceled: (agentId, turnId) => store.wasCanceled(agentId, turnId),
  });
  const bridge = new Bridge(store, host, adapters);
  server.handle(listRpc, () => bridge.list());
  server.handle(discoveriesRpc, ({ id, includeConfigured }) => bridge.discoveries(id, includeConfigured));
  server.handle(recentSendersRpc, ({ id, includeNames }) => bridge.recentSenders(id, includeNames));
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
  const removeTurnHook = server.addHook('agent.turn.after', async ({ agent, turnId, outcome }) => {
    if (turnId && outcome.kind === 'canceled') store.recordCanceled(agent.id, turnId);
  });
  void bridge.start();
  return async () => {
    removeTurnHook();
    try {
      await Promise.all([bridge.stop(), host.close()]);
    } finally {
      store.close();
    }
  };
}
