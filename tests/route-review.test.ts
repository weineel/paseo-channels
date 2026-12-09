import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { Bridge } from '../server/bridge.ts';
import { ArchivedProjectWorkspaceError, RouteReviewError } from '../server/errors.ts';
import { PaseoHost, type RunOptions } from '../server/paseo.ts';
import { Store } from '../server/store.ts';
import type { ChannelAdapter, Incoming } from '../shared/channel.ts';
import { publicConnection, type Connection, type Route } from '../shared/model.ts';

const route = {
  kind: 'project', projectId: 'p', baseBranch: 'main', launch: { kind: 'profile', profileId: 'default' },
} as const;
const groups = ['a', 'b'].map((chatId) => ({ chatId, members: ['member'], separateThreads: false, route }));
const bot: Connection = {
  id: 'bot', name: 'test', channel: 'feishu', enabled: true, progressEnabled: false, groups, dmOverrides: [], route,
};
const message: Incoming = {
  kind: 'group', id: 'test', chatId: 'a', senderId: 'member', mentioned: true, text: 'request',
};
const credentials = { appId: 'fake', appSecret: 'test' };
function pair(store: Store) {
  store.accept(bot.id, { ...message, kind: 'dm', senderId: 'owner', text: store.pair(bot.id).code });
}

test('项目工作区归档后，下一条消息按当前项目配置重建，同一群的后续消息继续使用新绑定', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-archive-rebuild-'));
  let store = new Store(dir);
  const connection = { ...bot, receiptFeedback: 'off' as const };
  store.save(connection, credentials);
  pair(store);
  const oldTarget = { workspaceId: 'old-workspace', agentId: 'old-agent' };
  const newTarget = { workspaceId: 'new-workspace', agentId: 'new-agent' };
  const created: Array<{ key: string; route: Route }> = [];
  let archived = false;
  const executed: Array<[string, string]> = [];
  const host = {
    async resolve(selected: Route, _title: string, key: string, previous?: typeof oldTarget) {
      if (previous) {
        if (archived && previous.workspaceId === oldTarget.workspaceId) {
          throw new ArchivedProjectWorkspaceError();
        }
        return previous;
      }
      created.push({ key, route: selected });
      return created.length === 1 ? oldTarget : newTarget;
    },
    async run(agent: string, _messageId: string, text: string, recovering: boolean, options?: RunOptions) {
      assert.equal(recovering, false);
      options?.beforeSubmit?.();
      executed.push([agent, text]);
      return { text: `答复 ${text}` };
    },
  };
  const replies: Array<[string | undefined, string]> = [];
  let firstReplyInterrupted = false;
  let receive!: (message: Incoming) => Promise<void>;
  const adapter: ChannelAdapter = {
    create: (_credentials, onMessage, status) => {
      receive = onMessage;
      return {
        async start() {
          status('online');
        },
        async stop() {},
        async reply(original, text) {
          if (original.id === '归档后第一条' && !firstReplyInterrupted) {
            firstReplyInterrupted = true;
            throw new Error('temporary disconnect');
          }
          replies.push([original.threadId, text]);
        },
      };
    },
  };
  const adapters = { feishu: adapter, discord: adapter, dingtalk: adapter, telegram: adapter };
  let bridge = new Bridge(store, host, adapters);
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const send = (text: string) => receive({ ...message, id: text, text, threadId: 'topic' });
  await bridge.start();
  await send('旧消息');
  await setImmediate();
  assert.deepEqual(executed, [[oldTarget.agentId, '旧消息']]);

  const currentRoute = { ...route, baseBranch: 'release' };
  await bridge.save(
    { ...connection, groups: [{ ...groups[0], route: currentRoute }, groups[1]] },
    undefined,
    bridge.list()[0].revision,
  );
  archived = true;
  await Promise.all([send('归档后第一条'), send('归档后第二条')]);
  await setImmediate();
  assert.ok(firstReplyInterrupted);
  assert.deepEqual(executed, [[oldTarget.agentId, '旧消息'], [newTarget.agentId, '归档后第一条']]);

  archived = false;
  await bridge.stop();
  store.close();
  store = new Store(dir);
  bridge = new Bridge(store, host, adapters);
  await bridge.start();
  await setImmediate();
  assert.deepEqual(executed, [
    [oldTarget.agentId, '旧消息'],
    [newTarget.agentId, '归档后第一条'],
    [newTarget.agentId, '归档后第二条'],
  ]);
  assert.equal(created.length, 2);
  assert.notEqual(created[0].key, created[1].key);
  assert.deepEqual(created[1].route, currentRoute);
  assert.deepEqual(replies, [
    ['topic', '答复 旧消息'],
    ['topic', '已创建新工作区，本次从新对话开始。\n\n答复 归档后第一条'],
    ['topic', '答复 归档后第二条'],
  ]);
  await send('原工作区恢复后');
  await setImmediate();
  assert.deepEqual(executed.at(-1), [newTarget.agentId, '原工作区恢复后']);
  assert.deepEqual(replies.at(-1), ['topic', '答复 原工作区恢复后']);
  assert.equal(created.length, 2);
});

test('绑定落盘后才发现项目工作区归档，尚未提交的消息可在新工作区处理', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-archive-before-submit-'));
  const initial = new Store(dir);
  initial.save({ ...bot, receiptFeedback: 'off' }, credentials);
  pair(initial);
  initial.accept(bot.id, message);
  const [pending] = initial.pending();
  initial.bind(pending, initial.binding(pending).key, { workspaceId: 'archived', agentId: 'old-agent' });
  initial.close();

  const store = new Store(dir);
  const submitted: string[] = [];
  const replies: string[] = [];
  const adapter: ChannelAdapter = {
    create: (_credentials, _receive, status) => ({
      async start() { status('online'); },
      async stop() {},
      async reply(original, text) {
        assert.deepEqual(original, message);
        replies.push(text);
      },
    }),
  };
  const bridge = new Bridge(store, {
    async resolve(_route, _title, _key, previous) {
      assert.equal(previous, undefined);
      return { workspaceId: 'replacement', agentId: 'replacement-agent' };
    },
    async run(agent, _key, _text, recovering, options) {
      assert.equal(recovering, false);
      if (agent === 'old-agent') throw new ArchivedProjectWorkspaceError();
      options?.beforeSubmit?.();
      submitted.push(agent);
      return { text: '已回答' };
    },
  }, { feishu: adapter, discord: adapter, dingtalk: adapter, telegram: adapter });
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  await setImmediate();
  assert.deepEqual(submitted, ['replacement-agent']);
  assert.deepEqual(replies, ['已创建新工作区，本次从新对话开始。\n\n已回答']);
});

test('重建等待时读取更新的项目配置，修正去向后首条答复仍会提示', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const dir = mkdtempSync(join(tmpdir(), 'channel-archive-config-'));
  const store = new Store(dir);
  const connection = { ...bot, receiptFeedback: 'off' as const };
  store.save(connection, credentials);
  pair(store);
  store.accept(bot.id, { ...message, id: 'old' });
  const [old] = store.pending();
  store.bind(old, store.binding(old).key, { workspaceId: 'archived', agentId: 'old-agent' });
  store.finish(old, 'delivered');

  const attempts: Array<{ key: string; branch?: string }> = [];
  const replies: string[] = [];
  let receive!: (message: Incoming) => Promise<void>;
  const adapter: ChannelAdapter = {
    create: (_credentials, onMessage, status) => {
      receive = onMessage;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply(_original, text) { replies.push(text); },
      };
    },
  };
  const bridge = new Bridge(store, {
    async resolve(selected, _title, key, previous) {
      if (previous) throw new ArchivedProjectWorkspaceError();
      assert.equal(selected.kind, 'project');
      attempts.push({ key, branch: selected.baseBranch });
      if (attempts.length === 1) throw new Error('宿主暂时不可用');
      if (selected.baseBranch !== 'fixed') throw new RouteReviewError('基准分支不存在。');
      return { workspaceId: 'replacement', agentId: 'replacement-agent' };
    },
    async run() { return { text: '新答复' }; },
  }, { feishu: adapter, discord: adapter, dingtalk: adapter, telegram: adapter });
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const saveBranch = (baseBranch: string) => bridge.save({
    ...connection,
    groups: [{ ...groups[0], route: { ...route, baseBranch } }, groups[1]],
  }, undefined, bridge.list()[0].revision);
  await bridge.start();
  await receive(message);
  await setImmediate();
  assert.equal(attempts[0]?.branch, 'main');

  t.mock.timers.tick(5001);
  await saveBranch('missing');
  await setImmediate();
  assert.equal(attempts[1]?.branch, 'missing');
  assert.deepEqual(replies, ['基准分支不存在。']);
  assert.equal(bridge.list()[0].needsRouteReview, true);

  await saveBranch('fixed');
  await receive({ ...message, id: 'retry' });
  await setImmediate();
  assert.equal(attempts[2]?.branch, 'fixed');
  assert.equal(new Set(attempts.map((entry) => entry.key)).size, 1);
  assert.deepEqual(replies, ['基准分支不存在。', '已创建新工作区，本次从新对话开始。\n\n新答复']);
  assert.equal(bridge.list()[0].needsRouteReview, undefined);
});

test('恢复已派发的原回合时发现聊天已归档，保留回合、向原群回信并提醒所有者', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-route-recover-'));
  const store = new Store(dir);
  store.save(bot, credentials);
  pair(store);
  store.accept(bot.id, message);
  const [job] = store.pending();
  store.bind(job, store.binding(job).key, { workspaceId: 'w', agentId: 'a' });
  Object.assign(job, { started: true, notified: true, turnId: 'original' });
  store.update(job);
  let sends = 0;
  const api = {
    agents: { ref: () => ({
      send: async () => { sends++; },
      timeline: {
        refetch: async () => ({ agent: { archivedAt: 'archived' }, entries: [], hasOlder: false }),
      },
    }) },
  };
  let notified = false;
  const adapter: ChannelAdapter = {
    create: (_credentials, _receive, status) => ({
      async start() { status('online'); },
      async stop() {},
      async reply(original, text) {
        assert.deepEqual(original, message);
        assert.match(text, /归档/);
        assert.equal(store.pending()[0].turnId, 'original');
        notified = true;
      },
    }),
  };
  const bridge = new Bridge(store, new PaseoHost({ api: api as never }), {
    feishu: adapter, telegram: adapter, dingtalk: adapter, discord: adapter,
  });
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  for (let i = 0; i < 100 && store.pending().length; i++) await delay(10);
  assert.equal(store.pending().length, 0);
  assert.ok(notified);
  assert.equal(sends, 0);
  assert.equal(bridge.list()[0].needsRouteReview, true);
});

test('群成员触发归档提示后，重启只补送原群提示，连接所有者仍能在设置看到重选提醒', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-route-review-'));
  let store = new Store(dir);
  store.save(bot, credentials);
  pair(store);
  store.accept(bot.id, { ...message, id: 'establish' });
  const [first] = store.pending();
  const target = { workspaceId: 'archived', agentId: 'original' };
  store.bind(first, store.binding(first).key, target);
  store.finish(first, 'delivered');
  store.accept(bot.id, message);
  let resolutions = 0;
  let attempts = 0;
  const hint = '工作区不可用或已归档，请在设置页重新选择消息去向。';
  const host = {
    async resolve(_route: unknown, _title: string, _key: string, previous?: unknown) {
      resolutions++;
      assert.deepEqual(previous, target);
      throw new RouteReviewError(hint);
    },
    async run(): Promise<never> { throw new Error('unexpected agent dispatch'); },
  };
  const adapter: ChannelAdapter = {
    create: (_credentials, _receive, status) => ({
      async start() { status('online'); },
      async stop() {},
      async reply(original, text) {
        assert.deepEqual(original, message);
        assert.equal(text, hint);
        if (++attempts === 1) throw new Error('temporary disconnect');
      },
    }),
  };
  const adapters = { feishu: adapter, discord: adapter, dingtalk: adapter, telegram: adapter };
  let bridge = new Bridge(store, host, adapters);
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  for (let i = 0; i < 100 && !attempts; i++) await delay(10);
  assert.equal(attempts, 1);
  assert.equal(publicConnection.parse(bridge.list()[0]).needsRouteReview, true);
  await bridge.stop();
  store.close();
  store = new Store(dir);
  bridge = new Bridge(store, host, adapters);
  await bridge.start();
  for (let i = 0; i < 100 && store.pending().length; i++) await delay(10);
  assert.equal(store.pending().length, 0);
  assert.equal(attempts, 2);
  assert.equal(resolutions, 1);
  assert.equal(bridge.list()[0].lastUnconfirmed, undefined);
  assert.equal(bridge.list()[0].needsRouteReview, true);
});

test('按故障绑定清理重选提醒，其他连接、其他去向、凭据更新各自独立', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-route-scope-'));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.save(bot, credentials);
  store.save({ ...bot, id: 'other' }, { ...credentials, appId: 'other-app' });
  pair(store);
  for (const group of groups) store.accept(bot.id, { ...message, chatId: group.chatId });
  for (const job of store.pending()) {
    const binding = store.binding(job);
    job.answer = '请重新选择消息去向。';
    job.failed = true;
    assert.equal(store.saveRouteFailure(job, binding.key), true);
    store.finish(job, 'delivered');
  }
  const flagged = () => store.list().map((c) => !!c.needsRouteReview);
  assert.deepEqual(flagged(), [true, false]);
  const unrelatedChange = { ...bot, route: { ...route, projectId: 'other-project' } };
  store.save(unrelatedChange, { ...credentials, appSecret: 'rotated' });
  assert.deepEqual(flagged(), [true, false]);
  store.accept(bot.id, { ...message, id: 'restored' });
  const [restored] = store.pending();
  store.bind(restored, store.binding(restored).key, { workspaceId: 'restored', agentId: 'a' });
  store.finish(restored, 'delivered');
  assert.deepEqual(flagged(), [true, false]);
  store.save({ ...unrelatedChange, groups: [groups[1]] });
  assert.deepEqual(flagged(), [true, false]);
  store.save({ ...unrelatedChange, groups: [{ ...groups[1], route: { ...route, baseBranch: 'fixed' } }] });
  assert.deepEqual(flagged(), [false, false]);
  store.accept(bot.id, { ...message, id: 'removed', chatId: 'b' });
  const [removed] = store.pending();
  store.saveRouteFailure(removed, store.binding(removed).key);
  assert.deepEqual(flagged(), [true, false]);
  store.save({ ...unrelatedChange, groups: [] });
  assert.deepEqual(flagged(), [false, false]);
});

test('解析期间已更正基准分支时，用新分支重试并且不向设置或群成员报告旧去向错误', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-route-race-'));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.save(bot, credentials);
  pair(store);
  store.accept(bot.id, message);
  const [job] = store.pending();
  const { key } = store.binding(job);
  const corrected = { ...route, baseBranch: 'fixed' };
  store.save({ ...bot, groups: [{ ...groups[0], route: corrected }] });
  job.failed = true;
  job.answer = '旧分支已不存在';
  assert.equal(store.saveRouteFailure(job, key), false);
  const [next] = store.pending();
  assert.deepEqual(next.route, corrected);
  assert.equal(next.answer, undefined);
  assert.equal(next.failed, undefined);
  assert.equal(store.list()[0].needsRouteReview, undefined);
});
