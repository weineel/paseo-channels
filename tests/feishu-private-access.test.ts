import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { Store } from '../server/store.ts';
import type { Connection } from '../shared/model.ts';
import type { Incoming } from '../shared/channel.ts';

const credentials = { appId: 'fixture-app', appSecret: 'test-only-secret' };
const connection: Connection = {
  id: 'feishu',
  channel: 'feishu',
  name: 'Test bot',
  enabled: true,
  groups: [],
  dmOverrides: [],
  route: { kind: 'workspace', workspaceId: 'default-workspace', launch: { kind: 'profile', profileId: 'profile' } },
};
const dm = (id: string, senderId: string, text = 'fixture message'): Incoming => ({
  id,
  senderId,
  chatId: 'private-' + senderId,
  kind: 'dm',
  mentioned: false,
  text,
});
const mention = (id: string, senderId: string, text = 'fixture message'): Incoming => ({
  id,
  senderId,
  chatId: 'fixture-chat',
  kind: 'group',
  mentioned: true,
  text,
});
const day = 24 * 60 * 60 * 1000;

function openStore(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'channel-feishu-private-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store };
}

test('新飞书连接配对后分别路由私聊，个人设置优先并保留不同发件人的绑定', (t) => {
  const { store } = openStore(t);
  const personal = { kind: 'agent', agentId: 'personal-agent', share: false } as const;
  store.save({ ...connection, dmOverrides: [{ senderId: 'alice', route: personal }] }, credentials, null);
  assert.equal(store.accept(connection.id, dm('before-pair', 'alice')), undefined);
  assert.equal(store.accept(connection.id, dm('pair', 'owner', store.pair(connection.id).code)), 'paired');
  assert.equal(store.accept(connection.id, dm('alice', 'alice')), 'queued');
  assert.equal(store.accept(connection.id, dm('bob', 'bob')), 'queued');
  assert.equal(store.accept(connection.id, dm('carol', 'carol')), 'queued');
  assert.equal(store.list()[0].feishuPrivateAccess, 'platform');

  const [alice, bob, carol] = store.pending();
  assert.deepEqual(alice.route, personal);
  assert.deepEqual(bob.route, connection.route);
  assert.deepEqual(carol.route, connection.route);
  for (const job of [alice, bob, carol]) assert.ok(store.current(job));
  assert.notEqual(store.binding(bob).key, store.binding(carol).key);
});

test('默认已有聊天关闭共享时，首个私聊发件人独占绑定，所有者也受共享检查', (t) => {
  const { store } = openStore(t);
  const id = connection.id;
  const route = { kind: 'agent', agentId: 'existing-agent', share: false } as const;
  const target = { agentId: route.agentId, workspaceId: 'existing-workspace' };
  store.save({ ...connection, route }, credentials, null);
  assert.equal(store.accept(id, dm('pair', 'owner', store.pair(id).code)), 'paired');
  assert.equal(store.accept(id, dm('first', 'alice')), 'queued');
  const [first] = store.pending();
  const firstBinding = store.binding(first);
  store.bind(first, firstBinding.key, target);

  assert.equal(store.accept(id, dm('second', 'owner')), 'queued');
  const [, owner] = store.pending();
  const ownerBinding = store.binding(owner);
  assert.notEqual(ownerBinding.key, firstBinding.key);
  assert.throws(() => store.bind(owner, ownerBinding.key, target), /已被其他会话使用/);
  assert.equal(store.binding(owner).previous, undefined);
  assert.ok(store.current(first));
});

test('既有飞书连接仍只接收所有者私聊，配对后显式启用且普通保存不会重置', (t) => {
  const { dir, store } = openStore(t);
  const fixture = new DatabaseSync(join(dir, 'channel.sqlite'));
  try {
    fixture.prepare('INSERT INTO bots(id, revision, spec, credentials) VALUES (?, ?, ?, ?)')
      .run(connection.id, 'old-revision', JSON.stringify(connection), JSON.stringify(credentials));
  } finally {
    fixture.close();
  }

  store.save({ ...connection, name: 'Ordinary edit' }, undefined, 'old-revision');
  assert.equal(store.list()[0].feishuPrivateAccess, undefined);
  assert.throws(() => store.save(
    { ...connection, feishuPrivateAccess: 'platform' }, undefined, store.list()[0].revision,
  ), /配对/);
  assert.equal(store.accept(connection.id, dm('pair', 'owner', store.pair(connection.id).code)), 'paired');
  assert.equal(store.accept(connection.id, dm('before-opt-in', 'alice')), undefined);
  assert.deepEqual(store.recentSenders(connection.id).map(({ senderId }) => senderId), ['alice']);
  assert.equal(store.accept(connection.id, dm('owner', 'owner')), 'queued');
  store.save({ ...connection, feishuPrivateAccess: 'platform' }, undefined, store.list()[0].revision);
  assert.equal(store.accept(connection.id, dm('after-opt-in', 'alice')), 'queued');

  store.save({ ...connection, name: 'Edit from old client' }, undefined, store.list()[0].revision);
  const reopened = new Store(dir);
  try {
    assert.equal(reopened.list()[0].feishuPrivateAccess, 'platform');
    assert.equal(reopened.accept(connection.id, dm('after-save', 'alice')), 'queued');
  } finally {
    reopened.close();
  }
});

test('其他渠道的私聊继续只接收所有者的消息', (t) => {
  const { store } = openStore(t);
  const id = 'telegram';
  store.save({ ...connection, id, channel: 'telegram', feishuPrivateAccess: 'platform' }, { token: 'test-only-token' }, null);
  assert.equal(store.accept(id, dm('pair', 'owner', store.pair(id).code)), 'paired');
  assert.equal(store.accept(id, dm('non-owner', 'alice')), undefined);
  assert.equal(store.accept(id, dm('owner', 'owner')), 'queued');
  assert.equal(store.list()[0].feishuPrivateAccess, undefined);
  assert.deepEqual(store.recentSenders(id), []);
});

test('近期飞书发件人仅来自配对后的私聊和群 @，按 ID 去重并隔离连接', (t) => {
  const { dir, store } = openStore(t);
  const id = connection.id;
  const initialAt = 31 * day;
  t.mock.timers.enable({ apis: ['Date'], now: initialAt });
  store.save({ ...connection, route: undefined }, credentials, null);
  store.accept(id, dm('early-dm', 'early-dm'));
  store.accept(id, mention('early-group', 'early-group'));
  assert.deepEqual(store.recentSenders(id), []);
  const { code } = store.pair(id);
  assert.equal(store.accept(id, dm('pair', 'owner', code)), 'paired');
  store.accept(id, dm('tried-code', 'tried-code', code));
  store.accept(id, { ...mention('ignored', 'ignored'), mentioned: false });
  store.accept(id, dm('alice-one', 'alice'));

  t.mock.timers.tick(1);
  store.accept(id, mention('bob', 'bob'));
  t.mock.timers.tick(1);
  store.accept(id, mention('alice-two', 'alice', ''));
  assert.deepEqual(store.pending(), []);
  const expected = [
    { senderId: 'alice', seenAt: initialAt + 2 },
    { senderId: 'bob', seenAt: initialAt + 1 },
  ];
  assert.deepEqual(store.recentSenders(id), expected);
  assert.deepEqual(store.recentSenders('unknown'), []);
  const other = 'another-feishu';
  store.save({ ...connection, id: other, route: undefined }, { ...credentials, appId: 'other-app' }, null);
  store.accept(other, dm('pair', 'another-owner', store.pair(other).code));
  store.accept(other, dm('other-dm', 'carol'));
  assert.deepEqual(store.recentSenders(other).map(({ senderId }) => senderId), ['carol']);
  assert.deepEqual(store.recentSenders(id), expected);

  const reopened = new Store(dir);
  try {
    assert.deepEqual(reopened.recentSenders(id), expected);
  } finally {
    reopened.close();
  }
  store.remove(id, store.list().find((item) => item.id === id)!.revision);
  store.save({ ...connection, route: undefined }, credentials, null);
  assert.equal(store.accept(id, dm('pair-new', 'new-owner', store.pair(id).code)), 'paired');
  assert.deepEqual(store.recentSenders(id), []);
});

test('飞书纯群 @ 只记录发件人，已启用的群和去向也不派发空请求', (t) => {
  const { store } = openStore(t);
  const id = connection.id;
  store.save({ ...connection, groups: [{ chatId: 'fixture-chat', members: ['alice'], separateThreads: false }] }, credentials);
  store.accept(id, dm('pair', 'owner', store.pair(id).code));
  assert.equal(store.accept(id, mention('mention-only', 'alice', '')), undefined);
  assert.deepEqual(store.pending(), []);
  assert.deepEqual(store.discoveries(id), []);
  assert.deepEqual(store.recentSenders(id).map(({ senderId }) => senderId), ['alice']);
});

test('发件人按飞书消息发生时间排序，重投和乱序的群事件不会刷新或回退时间', (t) => {
  const { store } = openStore(t);
  const id = connection.id;
  const now = 31 * day;
  t.mock.timers.enable({ apis: ['Date'], now });
  store.save({ ...connection, route: undefined }, credentials, null);
  store.accept(id, dm('pair', 'owner', store.pair(id).code));
  const first = { ...mention('alice-latest', 'alice'), sentAt: now - 200 };
  store.accept(id, first);
  t.mock.timers.tick(10);
  store.accept(id, { ...mention('bob', 'bob'), sentAt: now - 300 });
  store.accept(id, { ...dm('carol', 'carol'), sentAt: now - 100 });
  t.mock.timers.tick(10);
  store.accept(id, first);
  store.accept(id, { ...mention('alice-older', 'alice'), sentAt: now - 400 });
  store.accept(id, { ...dm('expired', 'expired'), sentAt: now - 30 * day });

  assert.deepEqual(store.recentSenders(id), [
    { senderId: 'carol', seenAt: now - 100 },
    { senderId: 'alice', seenAt: now - 200 },
    { senderId: 'bob', seenAt: now - 300 },
  ]);
  assert.deepEqual(store.discoveries(id).map(({ senderId }) => senderId), ['alice', 'bob']);
});

test('飞书缺少可用的发生时间时用到达时间，未来时间不会推迟过期', (t) => {
  const { store } = openStore(t);
  const id = connection.id;
  const now = 31 * day;
  t.mock.timers.enable({ apis: ['Date'], now });
  store.save({ ...connection, route: undefined }, credentials, null);
  store.accept(id, dm('pair', 'owner', store.pair(id).code));
  store.accept(id, { ...dm('future', 'future'), sentAt: now + day });
  t.mock.timers.tick(10);
  store.accept(id, dm('missing', 'missing'));
  assert.deepEqual(store.recentSenders(id), [
    { senderId: 'missing', seenAt: now + 10 },
    { senderId: 'future', seenAt: now },
  ]);
  t.mock.timers.tick(30 * day);
  assert.deepEqual(store.recentSenders(id), [{ senderId: 'missing', seenAt: now + 10 }]);
});

test('近期发件人包含 30 天内的既有群 @ 数据并仅展示最新 100 人', (t) => {
  const { dir, store } = openStore(t);
  const id = connection.id;
  const now = 31 * day;
  t.mock.timers.enable({ apis: ['Date'], now });
  store.save({ ...connection, route: undefined }, credentials, null);
  store.accept(id, dm('pair', 'owner', store.pair(id).code));
  const fixture = new DatabaseSync(join(dir, 'channel.sqlite'));
  try {
    const insert = fixture.prepare('INSERT INTO discoveries(bot,chat,sender,name,seen) VALUES(?,?,?,?,?)');
    insert.run(id, 'old-group', 'expired', 'Expired group', now - 30 * day - 1);
    insert.run(id, 'first-group', 'active', 'First group', now - 30 * day);
    insert.run(id, 'second-group', 'active', 'Second group', now - 2);
    insert.run(id, 'boundary-group', 'boundary', 'Boundary group', now - 30 * day);
  } finally {
    fixture.close();
  }
  assert.deepEqual(store.recentSenders(id), [
    { senderId: 'active', seenAt: now - 2 },
    { senderId: 'boundary', seenAt: now - 30 * day },
  ]);

  for (let person = 0; person < 101; person += 1) {
    t.mock.timers.tick(1);
    store.accept(id, dm(String(person), 'person-' + person));
  }
  assert.deepEqual(
    store.recentSenders(id).map(({ senderId }) => senderId),
    Array.from({ length: 100 }, (_, index) => 'person-' + (100 - index)),
  );
  t.mock.timers.tick(30 * day + 1);
  assert.deepEqual(store.recentSenders(id), []);
});

test('飞书附件默认开启，保存关闭后重新打开仍关闭', async (t) => {
  const { normalizeConnection } = await import('../client/form.ts');
  const { dir, store } = openStore(t);
  store.save(connection, credentials, null);
  const bot = store.list()[0];
  assert.equal(normalizeConnection(bot).receiveAttachments, true);
  store.save(normalizeConnection({ ...bot, receiveAttachments: false }), undefined, bot.revision);
  const reopened = new Store(dir);
  try {
    assert.equal(reopened.list()[0].receiveAttachments, false);
  } finally {
    reopened.close();
  }
});

test('旧版飞书连接关闭过附件时，升级后开关与实际取件仍关闭', t => {
  const { dir, store } = openStore(t);
  store.save(connection, credentials, null);
  const fixture = new DatabaseSync(join(dir, 'channel.sqlite'));
  try {
    fixture.prepare('UPDATE bots SET spec=? WHERE id=?')
      .run(JSON.stringify({ ...connection, feishuAttachments: false }), connection.id);
  } finally {
    fixture.close();
  }
  assert.equal(store.list()[0].receiveAttachments, false);
  assert.equal(store.attachmentsEnabled(connection.id), false);
});
