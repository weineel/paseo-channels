import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import type { ChannelAdapter, Incoming, Transport } from '../shared/channel.ts';
import type { Route } from '../shared/model.ts';

const workspace: Route = {
  kind: 'workspace',
  workspaceId: 'w',
  launch: { kind: 'profile', profileId: 'p' },
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup(
  t: TestContext,
  routes: Record<string, Route>,
  resolve: ConstructorParameters<typeof Bridge>[1]['resolve'],
  chatName?: Transport['chatName'],
) {
  const directory = mkdtempSync(join(tmpdir(), 'channel-dispatch-order-'));
  const store = new Store(directory);
  const started: string[] = [];
  const received = new Map<string, (message: Incoming) => Promise<void>>();
  const adapter: ChannelAdapter = {
    create(credentials, receive, status) {
      received.set(credentials.appId, receive);
      return {
        async start() {
          status('online');
        },
        async stop() {},
        async reply() {},
        chatName,
      };
    },
  };
  const bridge = new Bridge(
    store,
    {
      resolve,
      async run(_agent, _key, text) {
        started.push(text);
        return { text };
      },
    },
    { feishu: adapter, telegram: adapter, dingtalk: adapter, discord: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(directory, { force: true, recursive: true });
  });
  const message = (text: string): Incoming => ({
    id: text,
    text,
    senderId: 'owner',
    chatId: 'dm',
    kind: 'dm',
    mentioned: false,
  });
  for (const [id, route] of Object.entries(routes)) {
    store.save(
      {
        id,
        name: id,
        route,
        channel: 'feishu',
        enabled: true,
        groups: [],
        dmOverrides: [],
      },
      { appId: id, appSecret: 'test' },
    );
    store.accept(id, { ...message('pair'), text: store.pair(id).code });
  }
  await bridge.start();
  return {
    started,
    send: (bot: string, text: string) => received.get(bot)!(message(text)),
    remove: (bot: string) => {
      const connection = store.list().find((item) => item.id === bot)!;
      return bridge.remove(bot, connection.revision);
    },
  };
}

test('一个工作区解析未返回时，另一连接的独立工作区和已有聊天仍可执行', async (t) => {
  const slow = deferred();
  const existing: Route = { kind: 'agent', agentId: 'existing', share: false };
  const { send, started } = await setup(
    t,
    {
      slow: workspace,
      fast: workspace,
      existing,
    },
    async (route, title, key) => {
      if (title.startsWith('slow ·')) await slow.promise;
      return { workspaceId: 'w', agentId: route.kind === 'agent' ? route.agentId : key };
    },
  );
  try {
    await send('slow', 'slow first');
    await send('slow', 'slow second');
    await send('fast', 'fast');
    await send('existing', 'existing');
    await setImmediate();
    assert.deepEqual([...started].sort(), ['existing', 'fast']);
  } finally {
    slow.resolve();
  }
  await setImmediate();
  assert.deepEqual(started.slice(-2), ['slow first', 'slow second']);
});

test('首条消息解析退避时，同会话后到消息等待，重试成功后依次执行', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const titles: string[] = [];
  let lookups = 0;
  const { send, started } = await setup(
    t,
    { bot: workspace },
    async (_route, title, key) => {
      titles.push(title);
      if (titles.length === 1) throw new Error('暂时无法连接宿主');
      return { workspaceId: 'w', agentId: key };
    },
    async () => {
      lookups++;
      return '测试用户';
    },
  );
  await send('bot', 'first');
  await send('bot', 'second');
  await setImmediate();
  assert.deepEqual(titles, ['bot · 测试用户']);
  assert.deepEqual(started, []);
  t.mock.timers.tick(5001);
  await send('bot', 'third');
  await setImmediate();
  assert.deepEqual(started, ['first', 'second', 'third']);
  assert.equal(titles[1], 'bot · 测试用户');
  assert.equal(lookups, 1);
});

test('显式选择已有聊天的消息等待同一 agent 之前的工作区消息', async (t) => {
  const slow = deferred();
  const existing: Route = { kind: 'agent', agentId: 'created', share: true };
  const resolved: string[] = [];
  const { send, started } = await setup(
    t,
    { original: workspace, selected: existing },
    async (route, _title, _key, previous) => {
      resolved.push(route.kind);
      if (previous) await slow.promise;
      return { workspaceId: 'w', agentId: 'created' };
    },
  );
  try {
    await send('original', 'create');
    await setImmediate();
    assert.deepEqual(started, ['create']);
    await send('original', 'reuse');
    await send('selected', 'select');
    await setImmediate();
    assert.deepEqual(resolved, ['workspace', 'workspace']);
  } finally {
    slow.resolve();
  }
  await setImmediate();
  assert.deepEqual(resolved, ['workspace', 'workspace', 'agent']);
  // The original workspace binding is private, so the selected route is refused after its turn.
  assert.deepEqual(started, ['create', 'reuse']);
});

test('移除连接后迟到的解析结果不会启动原回合或清掉其他连接的新请求', async (t) => {
  const slow = deferred();
  const next = deferred();
  const resolving: string[] = [];
  const { send, started, remove } = await setup(
    t,
    { bot: workspace, other: workspace },
    async (_route, title, key) => {
      resolving.push(title);
      await (title.startsWith('bot ·') ? slow.promise : next.promise);
      return { workspaceId: 'w', agentId: key };
    },
  );
  try {
    await send('bot', 'cancelled');
    await setImmediate();
    assert.equal(resolving.length, 1);
    await remove('bot');
    await send('other', 'new request');
    await setImmediate();
    assert.equal(resolving.length, 2);
    slow.resolve();
    await setImmediate();
  } finally {
    slow.resolve();
    next.resolve();
  }
  await setImmediate();
  assert.deepEqual(started, ['new request']);
});
