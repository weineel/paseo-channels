import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import type { Incoming, Transport, ChannelAdapter } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';
test('共享 agent 按序执行，其他 agent 可并行，结果各回原消息', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-dispatch-'));
  const db = new Store(dir);
  const started: string[] = [],
    replies: string[] = [];
  const gates = new Map<string, () => void>();
  const adapter: ChannelAdapter = {
    create: (_credentials, _receive, status) =>
      ({
        async start() {
          status('online');
        },
        async stop() {},
        async reply(m, text) {
          replies.push(m.id + '=' + text);
        },
      }) satisfies Transport,
  };
  const host = {
    async resolve(route: any) {
      return { workspaceId: 'w', agentId: route.agentId };
    },
    async run(_agent: string, _key: string, text: string) {
      started.push(text);
      await new Promise<void>((resolve) => gates.set(text, resolve));
      return { text: 'reply ' + text };
    },
  };
  const app = new Bridge(db, host, {
    feishu: adapter,
    discord: adapter,
    telegram: adapter,
    dingtalk: adapter,
  });
  t.after(async () => {
    for (const fn of gates.values()) fn();
    await app.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const [id, agentId] of [
    ['a', 'same'],
    ['b', 'same'],
    ['c', 'different'],
  ]) {
    db.save(
      {
        id,
        name: id,
        channel: 'feishu',
        enabled: true,
        groups: [],
        dmOverrides: [],
        route: { kind: 'agent', agentId, share: true },
      },
      { appId: id, appSecret: 's' },
    );
    db.accept(id, {
      id: 'pair',
      chatId: id,
      senderId: id,
      kind: 'dm',
      mentioned: false,
      text: db.pair(id).code,
    });
    const m: Incoming = { id, kind: 'dm', chatId: id, senderId: id, text: id, mentioned: false };
    db.accept(id, m);
    db.accept(id, m);
  }
  await app.start();
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 15));
    assert.ok(f());
  };
  await until(() => started.includes('c'));
  assert.deepEqual(started, ['a', 'c']);
  gates.get('a')!();
  gates.get('c')!();
  await until(() => started.includes('b'));
  gates.get('b')!();
  await until(() => db.pending().length === 0);
  assert.deepEqual(replies.filter((x) => x.includes('=reply')).sort(), [
    'a=reply a',
    'b=reply b',
    'c=reply c',
  ]);
});

test('首条请求的工作区解析暂时失败时，同会话的第二条不能先执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-resolve-order-'));
  const store = new Store(dir);
  let calls = 0;
  const ran: string[] = [];
  const adapter: ChannelAdapter = {
    create: (_c, _r, status) => ({
      async start() {
        status('online');
      },
      async stop() {},
      async reply() {},
    }),
  };
  const bridge = new Bridge(
    store,
    {
      async resolve() {
        if (++calls === 1) throw new Error('temporary');
        return { agentId: 'one', workspaceId: 'w' };
      },
      async run(_id, _key, text) {
        ran.push(text);
        return { text: 'ok' };
      },
    },
    { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.save(
    {
      id: 'bot',
      name: 'bot',
      channel: 'feishu',
      enabled: true,
      groups: [],
      dmOverrides: [],
      route: { kind: 'workspace', workspaceId: 'w', launch: { kind: 'profile', profileId: 'p' } },
    },
    { appId: 'app', appSecret: 'fake' },
  );
  const dm: Incoming = {
    id: 'first',
    kind: 'dm',
    senderId: 'me',
    chatId: 'me',
    text: 'one',
    mentioned: false,
  };
  store.accept('bot', { ...dm, text: store.pair('bot').code });
  store.accept('bot', dm);
  store.accept('bot', { ...dm, id: 'second', text: 'two' });
  await bridge.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ran, []);
});

function avatarBridge(t: TestContext, adapter: ChannelAdapter) {
  const dir = mkdtempSync(join(tmpdir(), 'channel-avatar-'));
  const store = new Store(dir);
  const bridge = new Bridge(store, {
    async resolve() { throw new Error('Unexpected route'); },
    async run() { throw new Error('Unexpected message'); },
  }, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { bridge, dir };
}

test('机器人头像上线后可读，停用和重启后保留，且不会使设置版本失效', async (t) => {
  const avatarUrl = 'https://avatar.example.com/bot.png';
  const { bridge, dir } = avatarBridge(t, {
    create: (_credentials, _receive, status) => ({
      async start() { status('online'); },
      async stop() {},
      async reply() {},
      async avatar() { return avatarUrl; },
    }),
  });
  const bot: Connection = { id: 'bot', name: 'bot', channel: 'feishu', enabled: true, groups: [], dmOverrides: [] };
  await bridge.start();
  const created = await bridge.save(bot, { appId: 'test-app', appSecret: 'fake' }, null);
  assert.ok(created);
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
  assert.equal(bridge.list()[0]?.revision, created.revision);

  const disabled = await bridge.save({ ...bot, enabled: false }, undefined, created.revision);
  assert.equal(disabled?.status, 'disabled');
  assert.equal(disabled?.avatarUrl, avatarUrl);
  await bridge.stop();
  const reopened = new Store(dir);
  try {
    assert.equal(reopened.list()[0]?.avatarUrl, undefined);
    assert.equal(reopened.list({ includeAvatars: true })[0]?.avatarUrl, avatarUrl);
  } finally {
    reopened.close();
  }
});

test('钉钉连接在首次观测到群后补查头像，权限失败不为每条消息重试', async (t) => {
  let receiveGroup: Parameters<ChannelAdapter['create']>[1];
  let reportStatus: Parameters<ChannelAdapter['create']>[2];
  const lookups: Array<Parameters<NonNullable<Transport['avatar']>>[0]> = [];
  const { bridge } = avatarBridge(t, {
    create: (_credentials, receive, status) => {
      receiveGroup = receive;
      reportStatus = status;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply() {},
        async avatar(group) {
          lookups.push(group);
          throw new Error('Missing group permission');
        },
      };
    },
  });
  await bridge.start();
  await bridge.save({
    id: 'bot', name: 'bot', channel: 'dingtalk', enabled: true, groups: [], dmOverrides: [],
  }, { clientId: 'test-client', clientSecret: 'fake' }, null);
  await setImmediate();
  assert.deepEqual(lookups, []);
  const groupMessage: Incoming = {
    id: 'first', kind: 'group', chatId: 'known-group', senderId: 'me', mentioned: true, text: 'hello',
    replyData: { robotCode: 'actual-robot-code' },
  };
  await receiveGroup!(groupMessage);
  await receiveGroup!({ ...groupMessage, id: 'second' });
  reportStatus!('online');
  await setImmediate();
  assert.deepEqual(lookups, [{ chatId: 'known-group', robotCode: 'actual-robot-code' }]);
  assert.equal(bridge.list()[0]?.status, 'online');
  assert.equal(bridge.list()[0]?.avatarUrl, undefined);
  reportStatus!('connecting');
  reportStatus!('online');
  await setImmediate();
  assert.deepEqual(lookups, [
    { chatId: 'known-group', robotCode: 'actual-robot-code' },
    { chatId: 'known-group', robotCode: 'actual-robot-code' },
  ]);
});

test('在线钉钉连接保存首个已知群后可补查头像', async (t) => {
  const avatarUrl = 'https://avatar.example.com/dingtalk.png';
  const { bridge } = avatarBridge(t, {
    create: (_credentials, _receive, status) => ({
      async start() { status('online'); },
      async stop() {},
      async reply() {},
      async avatar(group) {
        return group?.chatId === 'configured-group' ? avatarUrl : undefined;
      },
    }),
  });
  const bot: Connection = { id: 'bot', name: 'bot', channel: 'dingtalk', enabled: true, groups: [], dmOverrides: [] };
  await bridge.start();
  const created = await bridge.save(bot, { clientId: 'test-client', clientSecret: 'fake' }, null);
  assert.ok(created);
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, undefined);
  await bridge.save({
    ...bot,
    groups: [{ chatId: 'configured-group', members: [], separateThreads: false }],
  }, undefined, created.revision);
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
});

test('钉钉已配置群查不到头像时，用实际群事件的机器人标识再试一次', async (t) => {
  const avatarUrl = 'https://avatar.example.com/dingtalk.png';
  let receiveGroup: Parameters<ChannelAdapter['create']>[1];
  let finishConfiguredLookup: () => void;
  const lookups: Array<Parameters<NonNullable<Transport['avatar']>>[0]> = [];
  const { bridge } = avatarBridge(t, {
    create: (_credentials, receive, status) => {
      receiveGroup = receive;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply() {},
        async avatar(group) {
          lookups.push(group);
          if (group?.robotCode === 'actual-robot-code') return avatarUrl;
          await new Promise<void>((resolve) => { finishConfiguredLookup = resolve; });
        },
      };
    },
  });
  await bridge.start();
  await bridge.save({
    id: 'bot', name: 'bot', channel: 'dingtalk', enabled: true, dmOverrides: [],
    groups: [{ chatId: 'group', members: [], separateThreads: false }],
  }, { clientId: 'test-client', clientSecret: 'fake' }, null);
  await setImmediate();
  await receiveGroup!({
    id: 'first', kind: 'group', chatId: 'group', senderId: 'me', mentioned: true, text: 'hello',
    replyData: { robotCode: 'actual-robot-code' },
  });
  finishConfiguredLookup!();
  await setImmediate();
  assert.deepEqual(lookups, [{ chatId: 'group' }, { chatId: 'group', robotCode: 'actual-robot-code' }]);
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
});

test('钉钉已知群都不可用时，仍可从实际群消息补取头像', async (t) => {
  const avatarUrl = 'https://avatar.example.com/dingtalk.png';
  const lookups: string[] = [];
  let receiveGroup: Parameters<ChannelAdapter['create']>[1];
  const { bridge } = avatarBridge(t, {
    create: (_credentials, receive, status) => {
      receiveGroup = receive;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply() {},
        async avatar(group) {
          if (!group) return;
          lookups.push(group.chatId);
          return group.chatId === 'live-available' ? avatarUrl : undefined;
        },
      };
    },
  });
  await bridge.start();
  const configGroup = (chatId: string) => ({ chatId, members: [], separateThreads: false });
  const configuredGroups = ['configured-first', 'configured-second', 'configured-third', 'configured-fourth'];
  const bot: Connection = {
    id: 'bot', name: 'bot', channel: 'dingtalk', enabled: true, dmOverrides: [],
    groups: configuredGroups.map(configGroup),
  };
  const created = await bridge.save(bot, { clientId: 'test-client', clientSecret: 'fake' }, null);
  assert.ok(created);
  await setImmediate();
  assert.deepEqual(lookups, configuredGroups);
  await bridge.save({ ...bot, groups: [...bot.groups, configGroup('configured-later')] }, undefined, created.revision);
  await setImmediate();
  const groupMessage: Incoming = {
    id: 'first', kind: 'group', chatId: 'live-unavailable', senderId: 'me', mentioned: true, text: 'hello',
    replyData: { robotCode: 'actual-robot-code' },
  };
  await receiveGroup!(groupMessage);
  await setImmediate();
  await receiveGroup!({ ...groupMessage, id: 'same-group' });
  await receiveGroup!({ ...groupMessage, id: 'different-group', chatId: 'live-available' });
  await setImmediate();
  assert.deepEqual(lookups, [
    ...configuredGroups, 'configured-later', 'live-unavailable', 'live-available',
  ]);
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
});

test('头像读取独立于在线状态，重连或移除后旧请求不能覆盖当前头像', async (t) => {
  type AvatarResult = string | null | undefined;
  const downloads: Array<(result: AvatarResult) => void> = [];
  let reportStatus: Parameters<ChannelAdapter['create']>[2];
  const { bridge } = avatarBridge(t, {
    create: (_credentials, _receive, status) => {
      reportStatus = status;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply() {},
        avatar() { return new Promise<AvatarResult>((resolve) => downloads.push(resolve)); },
      };
    },
  });
  t.after(() => downloads.forEach((resolve) => resolve(undefined)));
  const reconnect = async () => {
    reportStatus!('connecting');
    reportStatus!('online');
    await setImmediate();
    return downloads.pop()!;
  };
  const bot: Connection = { id: 'bot', name: 'bot', channel: 'feishu', enabled: true, groups: [], dmOverrides: [] };
  const credentials = { appId: 'test-app', appSecret: 'fake' };
  await bridge.start();
  const created = await bridge.save(bot, credentials, null);
  assert.ok(created);
  await setImmediate();
  assert.equal(bridge.list()[0]?.status, 'online');
  assert.equal(bridge.list()[0]?.avatarUrl, undefined);
  const first = downloads.pop()!;
  const second = await reconnect();
  const avatarUrl = 'https://avatar.example.com/current.png';
  second(avatarUrl);
  first('https://avatar.example.com/outdated.png');
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);

  (await reconnect())(undefined);
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
  (await reconnect())('https://username:password@avatar.example.com/rejected.png');
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
  (await reconnect())(null);
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, undefined);

  (await reconnect())(avatarUrl);
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, avatarUrl);
  const removed = await reconnect();
  await bridge.remove(bot.id, created.revision);
  await bridge.save(bot, credentials, null);
  removed('https://avatar.example.com/removed.png');
  await setImmediate();
  assert.equal(bridge.list()[0]?.avatarUrl, undefined);
});
