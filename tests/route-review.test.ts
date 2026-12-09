import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Bridge } from '../server/bridge.ts';
import { RouteReviewError } from '../server/errors.ts';
import { PaseoHost } from '../server/paseo.ts';
import { Store } from '../server/store.ts';
import type { ChannelAdapter, Incoming } from '../shared/channel.ts';
import { publicConnection, type Connection } from '../shared/model.ts';

const route = {
  kind: 'project', projectId: 'p', baseBranch: 'main', launch: { kind: 'profile', profileId: 'default' },
} as const;
const groups = ['a', 'b'].map((chatId) => ({ chatId, members: ['member'], separateThreads: false, route }));
const bot: Connection = {
  id: 'bot', name: 'test', channel: 'feishu', enabled: true, groups, dmOverrides: [], route,
};
const message: Incoming = {
  kind: 'group', id: 'test', chatId: 'a', senderId: 'member', mentioned: true, text: 'request',
};
const credentials = { appId: 'fake', appSecret: 'test' };
function pair(store: Store) {
  store.accept(bot.id, { ...message, kind: 'dm', senderId: 'owner', text: store.pair(bot.id).code });
}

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
