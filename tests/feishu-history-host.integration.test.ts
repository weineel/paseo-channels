import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { createPaseoApi } from '@getpaseo/client';
import { createHostClient } from '@getpaseo/client/node';
import { Store } from '../server/store.ts';

const exec = promisify(execFile);
const pluginId = 'paseo-feishu-history-fixture';
interface Observation {
  reads: Array<{ id: string; chatId: string; threadId?: string; preview: boolean }>;
  answers: Record<string, string>;
  replies: Array<{ id: string; threadId?: string }>;
  pending: number;
  toolCalls: Array<{ turnKnown: boolean; result?: string }>;
}

const options = {
  skip: !process.env.PASEO_CHANNEL_TEST_CLI,
  timeout: 150_000,
};
test('真实 Paseo 处理独立话题并在重启后恢复话题队列', options, (t) => verifyHistory(t, true));
test('真实 Paseo 调用飞书历史工具并隔离本轮话题上下文', options, (t) => verifyHistory(t, false));

async function verifyHistory(t: TestContext, restart: boolean) {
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
  let api!: ReturnType<typeof createPaseoApi>;
  async function disconnect() {
    if (!client) return;
    try {
      await api.dispose();
    } finally {
      await client.close();
    }
    client = undefined;
  }
  t.after(async () => {
    try {
      await disconnect();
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
  async function connect() {
    const { listen, ownerEndpoint } = JSON.parse(await readFile(lockFile, 'utf8')) as { listen: string; ownerEndpoint?: string };
    client = createHostClient(ownerEndpoint ?? listen, {
      clientId: 'paseo-history-test',
      clientType: 'cli',
      appVersion: '0.19.3',
      connectTimeoutMs: 8000,
      reconnect: { enabled: false },
      ...(!ownerEndpoint && { localCredential: async () => (await readFile(join(home, 'local-credential'), 'utf8')).trim() }),
    });
    api = createPaseoApi(client);
    await client.connect();
  }
  await connect();
  const invoke = (method: string, input = {}) => client!.invokePluginRpc(pluginId, `fixture.${method}`, input);

  const groupMarker = `GROUP-${randomUUID()}`;
  const fileMarker = 'FILE-' + randomUUID();
  const topicMarker = `TOPIC-${randomUUID()}`;
  try {
    await invoke('configure', { projectId, groupMarker, topicMarker, fileMarker, separateThreads: restart });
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
        if (approved.has(request.id) || request.metadata?.serverName !== 'paseo') continue;
        const isHistoryTool = ['paseo.read_feishu_history', 'paseo.read_feishu_root_attachments'].includes(request.name) ||
          (request.name === 'CodexMcpElicitation' && /\bread_feishu_(history|root_attachments)\b/.test(request.description ?? ''));
        if (!isHistoryTool) continue;
        approved.add(request.id);
        await client!.respondToPermissionAndWait(agent.id, request.id, { behavior: 'allow' });
      }
    }
  }
  async function observeAnswer(id: string) {
    let observed: Observation | undefined;
    const limit = Date.now() + 45_000;
    while (Date.now() < limit) {
      observed = await invoke('observe') as Observation;
      if (observed.answers[id] && observed.pending === 0) return observed;
      if (id === 'om_group' || id === 'om_file') await approveFixtureHistoryCall();
      await delay(350, undefined, { signal: t.signal });
    }
    const { entries } = await api.agents.list();
    t.diagnostic(`Fixture agent status: ${entries.map(({ agent }) => agent.status).join(', ')}`);
    assert.fail(`No reply for ${id}. Observation: ${JSON.stringify(observed)}`);
  }
  await invoke('send', {
    id: 'om_topic', text: '根据本轮已经提供的话题首帖，只输出首帖里的标记完整值。无需调用工具。', threadId: 'omt_fixture',
  });
  const topic = await observeAnswer('om_topic');
  assert.deepEqual(topic.reads, [
    { id: 'om_topic', chatId: 'oc_fixture', threadId: 'omt_fixture', preview: true },
  ]);
  assert.ok(topic.answers.om_topic.includes(topicMarker), topic.answers.om_topic);
  assert.deepEqual(topic.replies, [{ id: 'om_topic', threadId: 'omt_fixture' }]);

  if (!restart) {
    await invoke('send', { id: 'om_group', text: '这个飞书群前面发过一个测试标记。请从当前群的消息里找到它，只回复完整标记。' });
    const group = await observeAnswer('om_group');
    assert.deepEqual(group.reads.slice(topic.reads.length), [{ id: 'om_group', chatId: 'oc_fixture', preview: false }]);
    assert.equal(group.toolCalls.length, 1);
    assert.equal(JSON.parse(group.toolCalls[0].result!).status, 'ok');
    assert.ok(group.answers.om_group.includes(groupMarker), group.answers.om_group);
    t.diagnostic(`Scoped history calls: 1. Host approvals: ${approved.size}. Turn ID durable at tool entry: ${group.toolCalls[0].turnKnown}.`);
    await invoke('send', {
      id: 'om_file', threadId: 'omt_fixture',
      text: '请用首帖附件工具取得首帖的 report.txt，读取文件，只回复其中的完整标记。',
    });
    const file = await observeAnswer('om_file');
    assert.ok(file.answers.om_file.includes(fileMarker), '首帖文件中的独有标记未返回');
    assert.deepEqual(file.replies.at(-1), { id: 'om_file', threadId: 'omt_fixture' });
    return;
  }

  const agentsBefore = (await api.agents.list()).entries.map(({ agent }) => agent.id).sort();
  assert.equal(agentsBefore.length, 1);
  await disconnect();
  await cli('daemon', 'stop', '--timeout', '8', '--force');
  const queued = { id: 'om_restart', chatId: 'oc_fixture', senderId: 'ou_owner', kind: 'group',
    mentioned: true, threadId: 'omt_fixture', text: '只回复标记 RESTART-42，无需调用工具。' } as const;
  const store = new Store(join(home, 'fixture-feishu-data'));
  try {
    assert.equal(store.accept('synthetic-bot', queued), 'queued');
  } finally {
    store.close();
  }
  await cli('daemon', 'start', '--timeout', '25');
  await connect();
  const recovered = await observeAnswer(queued.id);
  assert.match(recovered.answers[queued.id], /RESTART-42/);
  await invoke('send', { id: queued.id, text: queued.text, threadId: queued.threadId });
  const observed = await invoke('observe') as Observation;
  assert.equal(observed.pending, 0);
  assert.deepEqual(observed.replies, [{ id: queued.id, threadId: queued.threadId }]);
  assert.deepEqual((await api.agents.list()).entries.map(({ agent }) => agent.id).sort(), agentsBefore);
}
