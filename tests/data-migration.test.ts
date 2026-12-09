import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { migrateChannelData } from '../scripts/migrate-paseo-channels.ts';
import { dataDirectory } from '../server/data.ts';
import { Store } from '../server/store.ts';
import type { Incoming } from '../shared/channel.ts';
import { LEGACY_PLUGIN_ID, PLUGIN_ID } from '../shared/identity.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'paseo-channels-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const checkout = join(home, 'checkout');
  const gitDirectory = join(checkout, '.git');
  mkdirSync(gitDirectory, { recursive: true });
  const legacyDirectory = join(home, 'plugin-data', LEGACY_PLUGIN_ID);
  const database = join(legacyDirectory, 'channel.sqlite');
  const plugin = {
    id: LEGACY_PLUGIN_ID,
    source: 'git',
    enabled: false,
    status: 'disabled',
    installation: { identity: { kind: 'git', remote: pathToFileURL(gitDirectory).href, pluginPath: '.' } },
  };
  return { home, checkout, legacyDirectory, database, plugin };
}

test('迁移保留已配对连接、会话绑定、消息队列和回执，并拒绝覆盖重跑', async (t) => {
  const { home, checkout, legacyDirectory, database, plugin } = fixture(t);
  const store = new Store(legacyDirectory);
  const observer = new DatabaseSync(database);
  let sourceClosed = false;
  t.after(() => {
    if (!sourceClosed) store.close();
    observer.close();
  });
  observer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; BEGIN; SELECT count(*) FROM bots');
  const credentials = { appId: 'fixture-app', appSecret: 'fixture-secret' };
  store.save({
    id: 'bot',
    name: '研发助手',
    channel: 'feishu',
    enabled: true,
    groups: [],
    dmOverrides: [],
    route: { kind: 'agent', agentId: 'agent', share: false },
  }, credentials);
  const first: Incoming = {
    kind: 'dm', id: 'first', chatId: 'chat', senderId: 'owner', mentioned: false, text: 'first',
  };
  assert.equal(store.accept('bot', { ...first, text: store.pair('bot').code }), 'paired');
  assert.equal(store.accept('bot', first), 'queued');
  const [completed] = store.pending();
  const { key } = store.binding(completed);
  const agent = { agentId: 'agent', workspaceId: 'workspace' };
  store.bind(completed, key, agent);
  completed.turnId = 'finished-turn';
  completed.receipts = { answer: { messageId: 'sent-message' } };
  store.finish(completed, 'delivered');
  const second = { ...first, id: 'second', text: 'second' };
  assert.equal(store.accept('bot', second), 'queued');
  const [pending] = store.pending();
  store.bind(pending, key, agent);
  pending.started = true;
  pending.turnId = 'running-turn';
  store.update(pending);
  store.close();
  sourceClosed = true;
  assert.ok(existsSync(database + '-wal'));

  await migrateChannelData(home, checkout, [plugin]);
  const target = join(dataDirectory(home), 'channel.sqlite');
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.equal(statSync(dataDirectory(home)).mode & 0o777, 0o700);
  const migrated = new Store(dataDirectory(home));
  try {
    assert.equal(migrated.list()[0].owner, 'owner');
    assert.deepEqual(migrated.credentials('bot'), credentials);
    assert.deepEqual(migrated.pending(), [pending]);
    assert.deepEqual(migrated.binding(pending), { key, previous: agent });
    assert.equal(migrated.accept('bot', first), undefined);
    assert.equal(migrated.accept('bot', second), undefined);
  } finally {
    migrated.close();
  }
  const snapshot = new DatabaseSync(target, { readOnly: true });
  try {
    observer.exec('COMMIT');
    assert.deepEqual(snapshot.prepare('SELECT summary FROM deliveries').all(),
      observer.prepare('SELECT summary FROM deliveries').all());
    assert.match(String(snapshot.prepare('SELECT summary FROM deliveries').get()?.summary), /sent-message/);
  } finally {
    snapshot.close();
  }
  await assert.rejects(migrateChannelData(home, checkout, [plugin]), /目标数据库或其附属文件已存在/);
});

test('拒绝当前位置以外的旧安装，并要求在停用旧插件和安装新插件之间迁移', async (t) => {
  const { home, checkout, legacyDirectory, database, plugin } = fixture(t);
  mkdirSync(legacyDirectory, { recursive: true });
  writeFileSync(database, 'unrelated data');
  const unrelated = {
    ...plugin,
    installation: { identity: { kind: 'git', remote: 'https://github.com/other/paseo-channel' } },
  };
  await assert.rejects(migrateChannelData(home, checkout, [unrelated]), /未读取旧数据库/);
  await assert.rejects(migrateChannelData(home, checkout, [{
    ...plugin,
    installation: { identity: { ...plugin.installation.identity, pluginPath: 'other-plugin' } },
  }]), /未读取旧数据库/);
  const owned = {
    ...plugin,
    source: undefined,
    path: checkout,
    installation: { identity: { kind: 'directory', path: checkout } },
  };
  await assert.rejects(migrateChannelData(home, checkout, [
    { ...owned, enabled: true, status: 'running' },
  ]), /请先停用/);
  await assert.rejects(migrateChannelData(home, checkout, [
    owned, { id: PLUGIN_ID, enabled: false, status: 'disabled' },
  ]), /请在安装/);
  assert.equal(existsSync(dataDirectory(home)), false);
});
