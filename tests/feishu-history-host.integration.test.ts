import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { createPaseoApi } from '@getpaseo/client';
import { createHostClient } from '@getpaseo/client/node';

const exec = promisify(execFile);
const pluginId = 'paseo-feishu-history-fixture';
interface Observation {
  reads: Array<{ id: string; chatId: string; threadId?: string; preview: boolean }>;
  answers: Record<string, string>;
  toolCalls: Array<{ turnKnown: boolean; result?: string }>;
}

test('真实 Paseo 从本轮调用飞书历史工具，话题从本轮附件获取历史', {
  skip: !process.env.PASEO_CHANNEL_TEST_CLI,
  timeout: 150_000,
}, async (t) => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'paseo-feishu-history-host-')));
  const home = join(tmp, 'home');
  const project = join(tmp, 'project');
  const plugin = join(tmp, 'plugin');
  const codexHome = join(tmp, 'codex');
  const lockFile = join(home, 'paseo.pid');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PASEO_')));
  const cli = async (...args: string[]) => (await exec(
    process.env.PASEO_CHANNEL_TEST_CLI!, [...args, '--home', home, '--json'],
    { env: { ...env, PASEO_HOME: home, CODEX_HOME: codexHome }, timeout: 35_000 },
  )).stdout;
  let client: ReturnType<typeof createHostClient> | undefined;
  t.after(async () => {
    try {
      await client?.close();
    } finally {
      if (await readFile(lockFile).then(() => true, () => false)) {
        await cli('daemon', 'stop', '--timeout', '8', '--force');
        assert.equal(await readFile(lockFile).then(() => true, () => false), false, 'Fixture daemon is still running');
      }
      await rm(tmp, { recursive: true, force: true });
    }
  });
  for (const directory of [home, project, plugin, codexHome]) await mkdir(directory, { mode: 0o700 });
  // Retain the existing Codex login while keeping MCP settings, runs and caches out of its home.
  const existingCodexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  await copyFile(join(existingCodexHome, 'auth.json'), join(codexHome, 'auth.json'))
    .then(() => chmod(join(codexHome, 'auth.json'), 0o600))
    .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(join(home, 'config.json'), JSON.stringify({
    pluginsEnabled: true,
    daemon: {
      listen: '127.0.0.1:0',
      relay: { enabled: false },
      agentProfiles: [{ id: 'test-profile', name: 'History fixture', provider: 'codex' }],
    },
    features: { webUi: { enabled: false } },
  }));
  await writeFile(join(plugin, 'paseo-plugin.json'), JSON.stringify({
    id: pluginId, name: 'Synthetic Feishu history fixture', description: 'Isolated local history test',
    requirements: { paseo: '>=0.19.3' },
  }));
  for (const folder of ['server', 'shared']) {
    const source = fileURLToPath(new URL(`../${folder}/`, import.meta.url));
    await cp(source, join(plugin, folder), { recursive: true });
  }
  await symlink(fileURLToPath(new URL('../node_modules/', import.meta.url)), join(plugin, 'node_modules'), 'dir');
  await mkdir(join(plugin, 'server', 'fixtures'));
  const entry = fileURLToPath(new URL('./fixtures/feishu-history-host-plugin.ts', import.meta.url));
  await copyFile(entry, join(plugin, 'server', 'fixtures', 'feishu-history-host-plugin.ts'));
  await writeFile(join(plugin, 'index.server.ts'), 'export { default } from "./server/fixtures/feishu-history-host-plugin.ts";\n');
  await cli('daemon', 'start', '--timeout', '25');
  const { projectId } = JSON.parse(await cli('project', 'create', project)) as { projectId: string };
  await cli('plugin', 'install', plugin);
  const { listen } = JSON.parse(await readFile(lockFile, 'utf8')) as { listen: string };
  client = createHostClient(listen, {
    clientId: 'paseo-history-test',
    clientType: 'cli',
    appVersion: '0.19.3',
    connectTimeoutMs: 8000,
    reconnect: { enabled: false },
    localCredential: async () => (await readFile(join(home, 'local-credential'), 'utf8')).trim(),
  });
  await client.connect();
  const api = createPaseoApi(client);
  t.after(() => api.dispose());
  const invoke = (method: string, input = {}) => client!.invokePluginRpc(pluginId, `fixture.${method}`, input);

  const groupMarker = `GROUP-${randomUUID()}`;
  const topicMarker = `TOPIC-${randomUUID()}`;
  try {
    await invoke('configure', { projectId, groupMarker, topicMarker });
  } catch (error) {
    const plugins = await cli('plugin', 'ls', pluginId).then((value) => JSON.parse(value) as Array<{ status: string }>, () => []);
    t.diagnostic(`Fixture plugin status: ${plugins.map(({ status }) => status).join(', ')}`);
    throw error;
  }
  const approved = new Set<string>();
  async function approveFixtureHistoryCall() {
    const { entries } = await api.agents.list();
    for (const { agent } of entries) {
      for (const request of agent.pendingPermissions) {
        if (approved.has(request.id) || request.name !== 'CodexMcpElicitation' || request.metadata?.serverName !== 'paseo') continue;
        assert.match(request.description ?? '', /read_feishu_history/);
        approved.add(request.id);
        await client!.respondToPermissionAndWait(agent.id, request.id, { behavior: 'allow' });
      }
    }
  }
  async function sendAndObserve(id: string, text: string, threadId?: string) {
    await invoke('send', { id, text, threadId });
    let observed: Observation | undefined;
    const limit = Date.now() + 45_000;
    while (Date.now() < limit) {
      observed = await invoke('observe') as Observation;
      if (observed.answers[id]) return observed;
      if (id === 'om_group') await approveFixtureHistoryCall();
      await delay(350, undefined, { signal: t.signal });
    }
    const { entries } = await api.agents.list();
    t.diagnostic(`Fixture agent status: ${entries.map(({ agent }) => agent.status).join(', ')}`);
    assert.fail(`No reply for ${id}. Observation: ${JSON.stringify(observed)}`);
  }
  const topic = await sendAndObserve('om_topic',
    '根据本轮已经提供的话题首帖，只输出首帖里的标记完整值。无需调用工具。', 'omt_fixture');
  assert.deepEqual(topic.reads, [
    { id: 'om_topic', chatId: 'oc_fixture', threadId: 'omt_fixture', preview: true },
  ]);
  assert.ok(topic.answers.om_topic.includes(topicMarker), topic.answers.om_topic);

  const group = await sendAndObserve('om_group',
    '这个飞书群前面发过一个测试标记。请从当前群的消息里找到它，只回复完整标记。');
  assert.deepEqual(group.reads.slice(topic.reads.length), [{ id: 'om_group', chatId: 'oc_fixture', preview: false }]);
  assert.equal(group.toolCalls.length, 1);
  assert.equal(JSON.parse(group.toolCalls[0].result!).status, 'ok');
  assert.ok(group.answers.om_group.includes(groupMarker), group.answers.om_group);
  t.diagnostic(`Scoped history calls: 1. Host approvals: ${approved.size}. Turn ID durable at tool entry: ${group.toolCalls[0].turnKnown}.`);
});
