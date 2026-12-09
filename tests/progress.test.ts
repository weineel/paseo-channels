import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProgressView, Transport } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';
import { RunProgress } from '../server/progress.ts';
import { Store } from '../server/store.ts';

function progressFixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'channel-progress-'));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const settings: Connection = {
    id: 'b',
    name: 'bot',
    channel: 'discord',
    enabled: true,
    groups: [],
    dmOverrides: [],
    route: { kind: 'agent', agentId: 'agent', share: false },
  };
  store.save(settings, { token: 'fixture' });
  const message = {
    id: 'source',
    chatId: 'chat',
    kind: 'dm' as const,
    senderId: 'owner',
    mentioned: false,
    text: 'work',
  };
  store.accept('b', { ...message, text: store.pair('b').code });
  store.accept('b', message);
  const job = store.pending()[0];
  const target = store.binding(job);
  store.bind(job, target.key, { agentId: 'agent', workspaceId: 'workspace' });
  job.started = true;
  job.feedback = store.receiptSettings('b');
  store.update(job);
  return {
    settings, store, job,
    restart() {
      store.close();
      store = new Store(dir);
      return store;
    },
  };
}

test('宿主首次确认时已完成，原进度消息直接显示答案和终态工具，期间不触发输入状态', async (t) => {
  const { settings, store, job } = progressFixture(t);
  const views: ProgressView[] = [];
  let typing = 0;
  const progress = new RunProgress(job, {
    async start() {},
    async stop() {},
    async reply() {},
    async typing() { typing++; },
    async startProgress(_message, view) {
      views.push(view);
      return { messageId: 'card' };
    },
    async updateProgress(_message, receipt, view) {
      assert.equal(receipt.messageId, 'card');
      views.push(view);
      return true;
    },
  }, store, settings, () => assert.ok(store.current(job)));
  await progress.start();
  await progress.observe(undefined, '读取文件 · 已完成');
  assert.equal(await progress.finish('答案'), true);
  assert.equal(typing, 0);
  assert.deepEqual(views, [
    { title: '已接收', details: '已接收' },
    { title: '已完成', details: '已接收 → 已完成\n读取文件 · 已完成', answer: '答案' },
  ]);
});

test('进度按回合持久化，重启后仍可查看同一条消息，超长答案只回退一次', async (t) => {
  const fixture = progressFixture(t);
  const { settings } = fixture;
  let { store, job } = fixture;
  const views: ProgressView[] = [];
  const creates: string[] = [];
  let typing = 0;
  let retryClose = true;
  const transport: Transport = {
    async start() {},
    async stop() {},
    async reply() {},
    async typing() { typing++; },
    async startProgress(_message, view) {
      creates.push(view.title);
      return { messageId: 'card' };
    },
    async updateProgress(_m, _receipt, view) {
      views.push(view);
      if (view.title === '已取消' && !view.answer && retryClose) {
        retryClose = false;
        throw new Error('temporary');
      }
      return !view.answer;
    },
  };
  const resume = () =>
    new RunProgress(job, transport, store, settings, () => assert.ok(store.current(job)));
  const first = resume();
  assert.ok(await first.start());
  assert.deepEqual(creates, ['已接收']);
  assert.equal(typing, 0);
  await first.observe('执行中', 'read · 已完成');
  assert.equal(typing, 1);
  await first.observe('执行中', 'read · 已完成');
  await first.observe('等待批准');
  assert.equal(views.length, 2);
  store.recordCanceled('other-agent', 'turn');
  assert.equal(store.wasCanceled('agent', 'turn'), false);
  store.recordCanceled('agent', 'turn');
  job.turnId = 'turn';
  store.update(job);
  store = fixture.restart();
  assert.equal(store.wasCanceled('agent', 'turn'), true);
  job = store.pending()[0];
  job.canceled = true;
  const next = resume();
  assert.ok(await next.start());
  assert.deepEqual(creates, ['已接收']);
  await next.observe(undefined, 'read · 已完成');
  assert.equal(await next.finish('本轮已取消。'), false);
  await assert.rejects(next.closeAfterReply(), /temporary/);
  assert.equal(await next.finish('本轮已取消。'), false);
  await next.closeAfterReply();
  assert.equal(views.at(-1)?.title, '已取消');
  assert.equal(await next.finish('本轮已取消。'), false);
  assert.equal(views.length, 5);
  const details = store.progressDetails('b', 'chat', 'source', 'card');
  assert.equal(details, '已接收 → 执行中 → 等待批准 → 已取消\nread · 已完成');
  assert.equal(typing, 1);
  store.finish(job, 'delivered');
  assert.equal(store.wasCanceled('agent', 'turn'), false);
  assert.equal(store.progressDetails('b', 'chat', 'source', 'card'), details);
  assert.equal(store.progressDetails('another-bot', 'chat', 'source', 'card'), undefined);
  assert.equal(store.progressDetails('b', 'another-chat', 'source', 'card'), undefined);
  assert.equal(store.progressDetails('b', 'chat', 'source', 'another-card'), undefined);
});
