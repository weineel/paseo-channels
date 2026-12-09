import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { ChannelAdapter, Incoming } from '../shared/channel.ts';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';

test('重启恢复已派发回合和已确认分块，已删除的回信目标不能永久阻塞后续请求', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-crash-'));
  let store = new Store(dir);
  const message: Incoming = {
    id: 'first',
    kind: 'dm',
    chatId: 'dm',
    senderId: 'user',
    text: 'test',
    mentioned: false,
  };
  store.save(
    {
      id: 'r',
      channel: 'feishu',
      name: '验收',
      enabled: true,
      receiptFeedback: 'text',
      completionReaction: true,
      groups: [],
      dmOverrides: [],
      route: { kind: 'agent', agentId: 'a', share: false },
    },
    { appId: 'fake', appSecret: 'fake' },
  );
  store.accept('r', { ...message, text: store.pair('r').code });
  for (const id of ['first', 'partial', 'gone', 'last']) store.accept('r', { ...message, id });
  const jobs = store.pending();
  const binding = store.binding(jobs[0]);
  for (const job of jobs) store.bind(job, binding.key, { agentId: 'a', workspaceId: 'w' });
  Object.assign(jobs[0], { notified: true, started: true, turnId: 't0' });
  store.update(jobs[0]);
  Object.assign(jobs[1], {
    notified: true,
    started: true,
    answer: 'two chunks',
    sentChunks: 1,
    turnId: 't1',
  });
  store.update(jobs[1]);
  Object.assign(jobs[2], {
    notified: true,
    started: true,
    answer: 'gone',
    replyFailures: 2,
    turnId: 't2',
  });
  store.update(jobs[2]);
  store.close();
  store = new Store(dir);
  const sent: string[] = [],
    executed: string[] = [];
  const adapter: ChannelAdapter = {
    create: (_c, _r, status) => ({
      async start() {
        status('online');
      },
      async stop() {},
      async acknowledge(msg, emoji) {
        assert.equal(emoji, 'DONE');
        sent.push(msg.id + ':DONE');
        return { reactionId: msg.id + '-reaction' };
      },
      async reply(msg, text, delivery) {
        if (msg.id === 'gone') throw new Error('原消息已删除');
        if (msg.id === 'partial') {
          assert.equal(delivery?.sent, 1);
          delivery!.confirm(2);
        }
        sent.push(msg.id + ':' + text);
      },
    }),
  };
  const bridge = new Bridge(
    store,
    {
      async resolve() {
        return { agentId: 'a', workspaceId: 'w' };
      },
      async run(_agent, key, _text, recovering, options) {
        if (key === jobs[0].key) {
          assert.equal(recovering, true);
          assert.equal(options?.turnId, 't0');
          return { text: '已执行的回合', turnId: 't0' };
        }
        executed.push(key);
        options?.onTurnKnown?.('t3');
        assert.equal(store.pending().find((job) => job.key === key)?.turnId, 't3');
        return { text: '新的回合', turnId: 't3' };
      },
    },
    { feishu: adapter, discord: adapter, dingtalk: adapter, telegram: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  for (let i = 0; i < 100 && store.pending().length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.pending().length, 0);
  assert.deepEqual(executed, [jobs[3].key]);
  assert.deepEqual(sent, [
    'first:已执行的回合',
    'first:DONE',
    'partial:two chunks',
    'partial:DONE',
    'last:已收到，正在处理。',
    'last:新的回合',
    'last:DONE',
  ]);
  const db = new DatabaseSync(join(dir, 'channel.sqlite'), { readOnly: true });
  try {
    const deliveries = db
      .prepare('SELECT summary FROM deliveries ORDER BY seq')
      .all()
      .map((row) => JSON.parse(String(row.summary)));
    assert.deepEqual(
      deliveries.map((d) => [d.turnId, d.replyTo.chatId, d.replyTo.messageId]),
      [
        ['t0', 'dm', 'first'],
        ['t1', 'dm', 'partial'],
        ['t2', 'dm', 'gone'],
        ['t3', 'dm', 'last'],
      ],
    );
    assert.deepEqual(
      deliveries.map((delivery) => delivery.completionReaction?.id),
      ['first-reaction', 'partial-reaction', undefined, 'last-reaction'],
    );
  } finally {
    db.close();
  }
});
