import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Store } from '../server/store.ts';
import type { Connection } from '../shared/model.ts';
import type { Incoming } from '../shared/channel.ts';

test('升级旧 jobs 表保留待派发消息和回执，连接删除、重建与重启后都不会复用序号', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'channel-job-sequence-'));
  const file = join(directory, 'channel.sqlite');
  const db = new DatabaseSync(file);
  let store: Store | undefined;
  t.after(() => {
    store?.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const bot: Connection = {
    id: 'bot',
    name: 'bot',
    channel: 'feishu',
    enabled: true,
    groups: [],
    dmOverrides: [],
    route: { kind: 'agent', agentId: 'a', share: false },
  };
  const credentials = { appId: 'app', appSecret: 'fake' };
  const message: Incoming = {
    id: 'old',
    chatId: 'dm',
    senderId: 'owner',
    kind: 'dm',
    text: 'old',
    mentioned: false,
  };
  const oldData = {
    bot: bot.id,
    message,
    route: bot.route,
    scope: '["dm","owner",""]',
    key: 'old-key',
    title: 'bot · dm',
    started: false,
    notified: false,
    permission: false,
  };
  db.exec(`
    CREATE TABLE bots (id TEXT PRIMARY KEY, revision TEXT NOT NULL, spec TEXT NOT NULL, owner TEXT,
      credentials TEXT, pair_hash TEXT, expires INTEGER);
    CREATE TABLE jobs (seq INTEGER PRIMARY KEY, bot TEXT REFERENCES bots ON DELETE CASCADE,
      receipt TEXT, data TEXT, UNIQUE(bot,receipt));
    CREATE TABLE deliveries (seq INTEGER PRIMARY KEY REFERENCES jobs ON DELETE CASCADE, summary TEXT NOT NULL);
  `);
  db.prepare('INSERT INTO bots(id,revision,spec,owner,credentials) VALUES(?,?,?,?,?)').run(
    bot.id,
    'original',
    JSON.stringify(bot),
    'owner',
    JSON.stringify(credentials),
  );
  const insert = db.prepare('INSERT INTO jobs(seq,bot,receipt,data) VALUES(?,?,?,?)');
  insert.run(3, bot.id, '["dm","delivered"]', null);
  insert.run(17, bot.id, '["dm","old"]', JSON.stringify(oldData));
  db.prepare('INSERT INTO deliveries(seq,summary) VALUES(?,?)').run(3, '{"kind":"dm"}');

  store = new Store(directory);
  const [stale] = store.pending();
  assert.deepEqual(stale, { ...oldData, seq: 17 });
  assert.equal(db.prepare('SELECT summary FROM deliveries WHERE seq=3').get()?.summary, '{"kind":"dm"}');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  store.remove(bot.id, 'original');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deliveries').get()?.count, 0);
  store.close();
  store = new Store(directory);
  store.save(bot, credentials);
  store.accept(bot.id, { ...message, text: store.pair(bot.id).code });
  store.accept(bot.id, { ...message, id: 'new', text: 'new' });
  const [fresh] = store.pending();
  assert.ok(fresh.seq > stale.seq);

  store.update({ ...stale, answer: 'late' });
  store.finish(stale, 'unconfirmed');
  assert.deepEqual(store.pending(), [fresh]);
  assert.equal(store.list()[0].lastUnconfirmed, undefined);
  store.finish(fresh, 'delivered');
  store.finish(fresh, 'unconfirmed');
  assert.equal(store.list()[0].lastUnconfirmed, undefined);
  const summary = db.prepare('SELECT summary FROM deliveries WHERE seq=?').get(fresh.seq)?.summary;
  assert.equal(JSON.parse(String(summary)).outcome, 'delivered');
});
