import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RouteReviewError } from '../server/errors.ts';
import { Store } from '../server/store.ts';
import type { Incoming } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';

const route = { kind: 'agent', agentId: 'chat', share: true } as const;
const target = { agentId: 'chat', workspaceId: 'workspace' };
const group = { chatId: 'group', members: [], separateThreads: false, route };
const bot: Connection = { id: 'bot', name: '飞书', channel: 'feishu', enabled: true, groups: [group], dmOverrides: [] };
const dm: Incoming = { id: 'dm', kind: 'dm', chatId: 'private', senderId: 'owner', text: '业务消息', mentioned: false };
const mention: Incoming = { ...dm, id: 'mention', kind: 'group', chatId: group.chatId, mentioned: true };

function connect(store: Store, config: Connection, credential = config.id) {
  store.save(config, { appId: credential, appSecret: 'fixture' });
  assert.equal(store.accept(config.id, { ...dm, text: store.pair(config.id).code }), 'paired');
}

test('同一飞书群可继续读取各自话题的历史，解绑和重启后阻止其他群进入原聊天', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-history-source-'));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  connect(store, bot);

  store.accept(bot.id, mention);
  const [main] = store.pending();
  store.bind(main, store.binding(main).key, target);
  assert.equal(store.claimFeishuHistory(main, target.agentId), true);
  store.finish(main);

  store.accept(bot.id, { ...mention, id: 'topic', threadId: 'topic' });
  const [topic] = store.pending();
  assert.deepEqual(store.binding(topic).previous, target);
  store.bind(topic, store.binding(topic).key, target);
  assert.equal(store.claimFeishuHistory(topic, target.agentId), true);
  store.finish(topic);

  store.save({ ...bot, groups: [] });
  store.close();
  store = new Store(dir);
  store.save({ ...bot, groups: [{ ...group, chatId: 'other' }] });
  store.accept(bot.id, { ...mention, chatId: 'other' });
  const [other] = store.pending();
  const binding = store.binding(other);
  assert.throws(() => store.bind(other, binding.key, target), RouteReviewError);
  assert.ok(store.saveRouteFailure(other, binding.key));
  assert.equal(store.list()[0].needsRouteReview, true);
});

test('已配置共享聊天继续正常派发，撤销其他群后才可以带入飞书历史', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-history-shared-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const otherGroup = { ...group, chatId: 'other' };
  connect(store, { ...bot, groups: [group, otherGroup] });

  assert.equal(store.accept(bot.id, mention), 'queued');
  const [first] = store.pending();
  store.bind(first, store.binding(first).key, target);

  assert.equal(store.accept(bot.id, { ...mention, chatId: otherGroup.chatId }), 'queued');
  const second = store.pending()[1];
  store.bind(second, store.binding(second).key, target);
  store.bind(first, store.binding(first).key, target, { readFeishuHistory: true });
  assert.equal(store.canReadFeishuHistory(first, target.agentId), false);
  assert.equal(store.claimFeishuHistory(first, target.agentId), false);
  assert.equal(store.current(first), true);
  assert.equal(store.current(second), true);

  store.save(bot);
  assert.equal(store.claimFeishuHistory(second, target.agentId), false);
  assert.equal(store.canReadFeishuHistory(first, target.agentId), true);
  assert.equal(store.claimFeishuHistory(first, target.agentId), true);
});

test('启用飞书历史的新绑定即使还没读取内容，也拦截其他群绑定同一 Agent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-history-binding-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const otherGroup = { ...group, chatId: 'other' };
  connect(store, { ...bot, groups: [group, otherGroup] });
  store.accept(bot.id, mention);
  store.accept(bot.id, { ...mention, chatId: otherGroup.chatId });
  const [first, second] = store.pending();
  store.bind(first, store.binding(first).key, target, { readFeishuHistory: true });
  assert.throws(() => store.bind(second, store.binding(second).key, target), RouteReviewError);
  assert.equal(store.canReadFeishuHistory(first, target.agentId), true);
});

test('历史只交给已开始的原私聊回合，另一个私聊和机器人碰到来源限制', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-history-private-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const direct = { ...bot, route, groups: [] };
  connect(store, direct);
  assert.equal(store.accept(bot.id, dm), 'queued');
  const [first] = store.pending();
  store.bind(first, store.binding(first).key, target);
  assert.equal(store.pendingHistoryJob(target.agentId, first.key), undefined);
  first.started = true;
  store.update(first);
  assert.equal(store.pendingHistoryJob('wrong-agent', first.key), undefined);
  assert.equal(store.pendingHistoryJob(target.agentId, 'wrong-key'), undefined);
  assert.equal(store.pendingHistoryJob(target.agentId, first.key)?.message.chatId, 'private');
  assert.equal(store.claimFeishuHistory(first, target.agentId), true);

  assert.equal(store.accept(bot.id, { ...dm, chatId: 'other-private', senderId: 'other-sender' }), 'queued');
  const otherPrivate = store.pending()[1];
  assert.throws(() => store.bind(otherPrivate, store.binding(otherPrivate).key, target), RouteReviewError);

  connect(store, { ...direct, id: 'another-bot' });
  assert.equal(store.accept('another-bot', dm), 'queued');
  const otherBot = store.pending()[2];
  assert.throws(() => store.bind(otherBot, store.binding(otherBot).key, target), RouteReviewError);

  first.answer = '本轮已结束';
  store.update(first);
  assert.equal(store.pendingHistoryJob(target.agentId, first.key), undefined);
});

test('派发前替换已归档的项目 Agent 会丢弃旧历史附件，等待新 Agent 重新检查来源', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-history-rebuild-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const project = { kind: 'project', projectId: 'project', launch: { kind: 'profile', profileId: 'profile' } } as const;
  connect(store, { ...bot, groups: [{ ...group, route: project }] });
  assert.equal(store.accept(bot.id, { ...mention, threadId: 'topic' }), 'queued');
  const [original] = store.pending();
  const binding = store.binding(original);
  store.bind(original, binding.key, target);
  assert.equal(store.claimFeishuHistory(original, target.agentId), true);
  original.history = { context: '准备给原 Agent 的历史附件', hasMessages: true, cursorKey: 'fixture' };
  store.update(original);

  assert.equal(store.replaceArchivedBinding(original, binding.key), true);
  const [rebound] = store.pending();
  assert.equal(rebound.target, undefined);
  assert.equal(rebound.history, undefined);
  const replacement = { agentId: 'new-chat', workspaceId: 'new-workspace' };
  store.bind(rebound, store.binding(rebound).key, replacement);
  assert.equal(store.claimFeishuHistory(rebound, replacement.agentId), true);
});
