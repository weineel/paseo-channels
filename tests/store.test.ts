import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store } from '../server/store.ts';
import type { Connection } from '../shared/model.ts';
import type { Incoming } from '../shared/channel.ts';
const bot: Connection = {
  id: 'bot',
  name: '测试',
  channel: 'feishu',
  enabled: true,
  groups: [],
  dmOverrides: [],
  route: { kind: 'agent', agentId: 'one', share: false },
};
const dm: Incoming = {
  id: 'm',
  kind: 'dm',
  chatId: 'c',
  senderId: 'owner',
  text: 'hello',
  mentioned: false,
};
test('私聊配对只绑定当前连接，业务消息去重并在重启后保留，设置不回显凭据', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-store-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  let store = new Store(dir);
  store.save(bot, { appId: 'cli_fake', appSecret: 'fake-test-secret' });
  store.accept(bot.id, dm);
  assert.equal(store.pending().length, 0);
  assert.ok(!JSON.stringify(store.list()).includes('fake-test-secret'));
  const { code } = store.pair(bot.id);
  assert.equal(store.accept(bot.id, { ...dm, text: code }), 'paired');
  store.accept(bot.id, { ...dm, id: 'second', text: 'how are you' });
  store.accept(bot.id, { ...dm, id: 'second', text: 'how are you' });
  store.close();
  store = new Store(dir);
  try {
    assert.equal(store.list()[0].owner, 'owner');
    assert.equal(store.pending().length, 1);
  } finally {
    store.close();
  }
});
test('两个机器人同群同消息标识各自授权，独立话题复用绑定', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-groups-'));
  const db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const route = {
    kind: 'workspace',
    workspaceId: 'w',
    launch: { kind: 'profile', profileId: 'p' },
  } as const;
  for (const id of ['a', 'b']) {
    db.save(
      { ...bot, id, route, groups: [{ chatId: 'group', members: ['allowed'], separateThreads: true }] },
      { appId: id, appSecret: 'fake' },
    );
    db.accept(id, { ...dm, text: db.pair(id).code });
  }
  const topic: Incoming = {
    ...dm,
    kind: 'group',
    chatId: 'group',
    senderId: 'allowed',
    threadId: 't',
    mentioned: true,
  };
  db.accept('a', { ...topic, mentioned: false });
  db.accept('a', { ...topic, senderId: 'unauthorized' });
  assert.deepEqual(db.pending(), []);
  for (const id of ['a', 'b']) db.accept(id, topic);
  db.accept('a', { ...topic, id: 'next' });
  db.accept('a', { ...topic, id: 'other', threadId: 'u' });
  const keys = db.pending().map((job) => db.binding(job).key);
  assert.equal(keys.length, 4);
  assert.equal(keys[0], keys[2]);
  assert.equal(new Set(keys).size, 3);
});

test('群黑名单仅排除名单中的调用者，旧规则仍按白名单处理', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-group-access-'));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const group = { chatId: 'test-group', members: ['invited'], separateThreads: false };
  const saved = { ...bot, groups: [group] };
  const msg: Incoming = {
    ...dm,
    kind: 'group',
    chatId: group.chatId,
    senderId: 'member',
    mentioned: true,
  };
  store.save(saved, { appId: 'fixture', appSecret: 'test-only' });
  assert.equal(store.accept(bot.id, { ...dm, text: store.pair(bot.id).code }), 'paired');
  assert.equal(store.accept(bot.id, msg), undefined);
  assert.equal(store.accept(bot.id, { ...msg, id: 'legacy', senderId: 'invited' }), 'queued');

  const blocklist = { ...group, accessMode: 'blocklist' as const, members: [] };
  store.save({ ...saved, groups: [blocklist] });
  assert.equal(store.accept(bot.id, msg), 'queued');
  assert.equal(store.accept(bot.id, { ...msg, id: 'unnamed-mention', mentioned: false }), undefined);
  assert.equal(store.accept(bot.id, { ...msg, id: 'other-chat', chatId: 'other-chat' }), undefined);
  assert.equal(store.accept(bot.id, { ...dm, senderId: 'member' }), undefined);

  store.save({ ...saved, groups: [{ ...blocklist, members: ['member', 'owner'] }] });
  const queued = store.pending().find((job) => job.message.id === msg.id)!;
  assert.equal(store.current(queued), false);
  assert.equal(store.accept(bot.id, { ...msg, id: 'blocked' }), undefined);
  assert.equal(store.accept(bot.id, { ...msg, id: 'owner-blocked', senderId: 'owner' }), undefined);
  assert.equal(store.accept(bot.id, { ...dm, id: 'owner-dm' }), 'queued');

  store.close();
  store = new Store(dir);
  assert.equal(store.list()[0].groups[0].accessMode, 'blocklist');
  assert.equal(store.accept(bot.id, { ...msg, id: 'still-blocked' }), undefined);
  assert.equal(
    store.accept(bot.id, { ...msg, id: 'someone-else', senderId: 'another-member' }),
    'queued',
  );
});

test('配对码限时且限连接，已用的配对码无法转移所有者', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-pair-'));
  const store = new Store(dir);
  t.after(() => {
    t.mock.timers.reset();
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  for (const id of ['one', 'two']) store.save({ ...bot, id }, { appId: id, appSecret: 'fake' });
  const expired = store.pair('one');
  assert.equal(store.accept('two', { ...dm, text: expired.code }), undefined);
  t.mock.timers.tick(300001);
  assert.equal(store.accept('one', { ...dm, text: expired.code }), undefined);
  const fresh = store.pair('one');
  assert.equal(store.accept('one', { ...dm, text: fresh.code }), 'paired');
  assert.equal(store.accept('one', { ...dm, text: fresh.code, senderId: 'stranger' }), undefined);
  assert.equal(store.list()[0].owner, 'owner');
  assert.equal(store.list()[1].owner, null);
  assert.deepEqual(store.pending(), []);
});
test('相同 agent 的共享须所有会话主动开启，路由改变时释放原占用', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-sharing-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  for (const id of ['a', 'b']) {
    store.save(
      { ...bot, id, route: { kind: 'agent', agentId: 'one', share: id === 'b' } },
      { appId: id, appSecret: 'fake' },
    );
    store.accept(id, { ...dm, text: store.pair(id).code });
    store.accept(id, dm);
  }
  const [a, b] = store.pending();
  const target = { agentId: 'one', workspaceId: 'w' };
  store.bind(a, store.binding(a).key, target);
  assert.throws(() => store.bind(b, store.binding(b).key, target), /共享/);
  const prev = store.list().find((r) => r.id === 'a')!;
  store.save(
    { ...prev, route: { kind: 'agent', agentId: 'other', share: false } },
    undefined,
    prev.revision,
  );
  assert.equal(store.current(a), false);
  store.bind(b, store.binding(b).key, target);
  assert.throws(() => store.remove(prev.id, prev.revision), /刷新/);
});
test('工作区变更新建绑定，参数变更继续使用原 agent；取消群授权后不再投递', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-change-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const route = {
    kind: 'workspace',
    workspaceId: 'w',
    launch: { kind: 'profile', profileId: 'old' },
  } as const;
  const spec = { ...bot, route, groups: [{ chatId: 'g', members: ['m'], separateThreads: false }] };
  store.save(spec, { appId: 'fake', appSecret: 'fake' });
  store.accept(bot.id, { ...dm, text: store.pair(bot.id).code });
  const groupMsg = { ...dm, kind: 'group', chatId: 'g', senderId: 'm', mentioned: true } as const;
  store.accept(bot.id, groupMsg);
  const [job] = store.pending();
  const binding = store.binding(job);
  store.bind(job, binding.key, { agentId: 'old', workspaceId: 'w' });
  store.save({ ...spec, route: { ...route, launch: { kind: 'profile', profileId: 'edited' } } });
  store.accept(bot.id, { ...groupMsg, id: '2' });
  assert.equal(store.binding(store.pending()[1]).previous?.agentId, 'old');
  store.save({ ...spec, groups: [{ ...spec.groups[0], route: { ...route, workspaceId: 'new' } }] });
  store.accept(bot.id, { ...groupMsg, id: '3' });
  assert.notEqual(store.binding(store.pending()[2]).key, binding.key);
  store.save({ ...spec, groups: [] });
  assert.equal(store.current(job), false);
  assert.throws(() => store.bind(job, binding.key, { agentId: 'old', workspaceId: 'w' }), /去向/);
});

test('另一群关闭共享时，已绑定请求停止派发，尚未绑定的请求也不能恢复旧的共享权限', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-sharing-revoked-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const shared = { kind: 'agent', agentId: 'one', share: true } as const;
  const target = { agentId: 'one', workspaceId: 'w' };
  const group = { chatId: 'g', members: ['allowed'], separateThreads: false };
  const spec = { ...bot, route: shared, groups: [group] };
  for (const id of ['a', 'b']) {
    store.save({ ...spec, id }, { appId: id, appSecret: 'fake' });
    store.accept(id, { ...dm, text: store.pair(id).code });
  }
  const message: Incoming = { ...dm, kind: 'group', chatId: 'g', senderId: 'allowed', mentioned: true };
  store.accept('a', message);
  store.accept('b', message);
  store.accept('a', { ...message, id: 'queued' });
  const [a, b, queued] = store.pending();
  const binding = store.binding(a);
  store.bind(a, binding.key, target);
  store.bind(b, store.binding(b).key, target);
  assert.ok(store.current(b));

  store.save({ ...spec, id: 'a', groups: [{ ...group, route: { ...shared, share: false } }] });
  assert.equal(store.current(a), false);
  assert.equal(store.current(b), false);
  assert.equal(store.current(queued), false);
  assert.throws(() => store.bind(queued, binding.key, target), /去向/);

  store.accept('a', { ...message, id: 'after' });
  const fresh = store.pending().at(-1)!;
  assert.throws(() => store.bind(fresh, binding.key, target), /共享/);
  store.save({ ...spec, id: 'a', groups: [] });
  assert.ok(store.current(b));
  assert.equal(store.current(fresh), false);
});

test('完成或移除的任务不能继续投递给同 ID 重建的机器人', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-removed-job-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const credentials = { appId: 'fake', appSecret: 'fake' };
  store.save(bot, credentials);
  store.accept(bot.id, { ...dm, text: store.pair(bot.id).code });
  store.accept(bot.id, { ...dm, id: 'in-flight' });
  store.accept(bot.id, dm);
  const [old, done] = store.pending();
  store.finish(done);
  assert.equal(store.current(done), false);
  store.remove(bot.id, store.list()[0].revision);
  store.save(bot, credentials);
  store.accept(bot.id, { ...dm, text: store.pair(bot.id).code });
  store.accept(bot.id, { ...dm, id: 'in-flight' });
  assert.ok(store.current(store.pending()[0]));
  assert.equal(store.current(old), false);
});
