import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ChannelAdapter, Incoming, ProgressTimelineItem, ProgressView, Transport } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';
import { Bridge } from '../server/bridge.ts';
import { ActionError } from '../server/errors.ts';
import { RunProgress } from '../server/progress.ts';
import { Store } from '../server/store.ts';

function progressFixture(t: test.TestContext, channel: Connection['channel'] = 'discord') {
  const dir = mkdtempSync(join(tmpdir(), 'channel-progress-'));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const settings: Connection = {
    id: 'b',
    name: 'bot',
    channel,
    enabled: true,
    groups: [],
    dmOverrides: [],
    route: { kind: 'agent', agentId: 'agent', share: false },
  };
  store.save(settings, channel === 'feishu' ? { appId: 'fixture', appSecret: 'fixture' } : { token: 'fixture' });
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

test('飞书原进度卡交错显示正文和工具，独立答复与回退仍能完整交付', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-streaming-progress-'));
  const store = new Store(dir);
  const cases: (Pick<Connection, 'id'> & Partial<Connection>)[] = [
    { id: 'inline' },
    { id: 'stages', progressDetail: 'stages' },
    { id: 'separate', answerPlacement: 'reply' },
    { id: 'disabled', progressEnabled: false },
    { id: 'discord', channel: 'discord' },
    { id: 'fallback' },
    { id: 'failed' },
  ];
  const answer = '这是完整答复。';
  const failure = 'Paseo 回合失败，请在 Paseo 查看详情。';
  const firstText = { type: 'text', text: '我先核对文档。' } as const;
  const runningTool = { type: 'tool', call: { title: '读取文件', status: '执行中' } } as const;
  const completedTool = { type: 'tool', call: { title: '读取文件', status: '已完成' } } as const;
  const partialText = { type: 'text', text: '这是' } as const;
  const finalText = { type: 'text', text: answer } as const;
  const states = new Map(cases.map(({ id }) => [id, {
    cards: [] as string[], views: [] as ProgressView[], replies: [] as string[],
  }]));
  const adapter: ChannelAdapter = {
    create(credentials, _receive, status) {
      const id = credentials.appId ?? credentials.token;
      const state = states.get(id)!;
      return {
        async start() { status('online'); },
        async stop() {},
        async startProgress() {
          const messageId = `${id}-card`;
          state.cards.push(messageId);
          return { messageId };
        },
        async updateProgress(_message, receipt, view) {
          assert.equal(receipt.messageId, `${id}-card`);
          state.views.push(view);
          return id !== 'fallback' || view.title !== '已完成' ||
            !(view.answer || view.timeline?.some((block) => block.type === 'text' && block.text === answer));
        },
        async reply(_message, text) { state.replies.push(text); },
      };
    },
  };
  const bridge = new Bridge(store, {
    async resolve(route) {
      assert.equal(route.kind, 'agent');
      return { agentId: route.agentId, workspaceId: 'workspace' };
    },
    async run(agent, _message, _text, _recovering, options) {
      const timeline = (blocks: ProgressTimelineItem[]) => options?.includeTimeline
        ? blocks.filter((block) => block.type === 'text' || options.includeToolDetails)
        : undefined;
      await options?.onProgress?.('执行中', '', undefined, timeline([firstText]));
      await options?.onProgress?.('执行中', '', undefined, timeline([firstText, runningTool]));
      await options?.onProgress?.('执行中', '', undefined, timeline([firstText, completedTool, partialText]));
      if (agent === 'failed') throw new ActionError(failure, 'turn');
      await options?.onProgress?.(undefined, '', undefined, timeline([firstText, completedTool, finalText]));
      return { text: answer, turnId: 'turn' };
    },
  }, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const message: Incoming = {
    id: 'source', chatId: 'chat', kind: 'dm', senderId: 'owner', mentioned: false, text: 'work',
  };
  for (const config of cases) {
    const { id } = config;
    store.save({
      name: id, channel: 'feishu', enabled: true, dmOverrides: [], groups: [],
      route: { kind: 'agent', agentId: id, share: false }, ...config,
    }, config.channel === 'discord' ? { token: id } : { appId: id, appSecret: 'fixture' });
    assert.equal(store.accept(id, { ...message, text: store.pair(id).code }), 'paired');
    store.accept(id, message);
  }
  await bridge.start();
  await t.waitFor(() => assert.equal(store.pending().length, 0));

  const inline = states.get('inline')!;
  assert.deepEqual(inline.cards, ['inline-card']);
  assert.deepEqual(inline.views.filter((view) => view.title === '执行中').map((view) => view.timeline), [
    [firstText], [firstText, runningTool], [firstText, completedTool, partialText],
  ]);
  assert.equal(inline.views.at(-1)?.title, '已完成');
  assert.deepEqual(inline.views.at(-1)?.timeline, [firstText, completedTool, finalText]);
  assert.equal(inline.views.at(-1)?.answer, undefined);
  assert.deepEqual(inline.replies, []);

  assert.deepEqual(states.get('stages')?.views.at(-1)?.timeline, [firstText, finalText]);
  assert.deepEqual(states.get('disabled'), { cards: [], views: [], replies: [answer] });
  const separate = states.get('separate')!;
  assert.ok(separate.views.every((view) => !view.timeline && !view.answer));
  assert.deepEqual(separate.replies, [answer]);
  const discord = states.get('discord')!;
  assert.ok(discord.views.every((view) => !view.timeline));
  assert.equal(discord.views.at(-1)?.answer, answer);
  assert.deepEqual(discord.replies, []);
  const fallback = states.get('fallback')!;
  assert.deepEqual(fallback.replies, [answer]);
  assert.equal(fallback.views.at(-1)?.title, '已完成');
  assert.equal(fallback.views.at(-1)?.timeline, undefined);
  const failed = states.get('failed')!;
  assert.equal(failed.views.at(-1)?.title, '失败');
  assert.equal(failed.views.at(-1)?.answer, failure);
  assert.equal(failed.views.at(-1)?.timeline, undefined);
});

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

test('飞书新增网页来源后更新原消息，重启续发答复时保留来源', async (t) => {
  const fixture = progressFixture(t, 'feishu');
  const views: ProgressView[] = [];
  const transport: Transport = {
    async start() {},
    async stop() {},
    async reply() {},
    async startProgress() { return { messageId: 'card' }; },
    async updateProgress(_message, receipt, view) {
      assert.equal(receipt.messageId, 'card');
      views.push(view);
      return true;
    },
  };
  const first = new RunProgress(fixture.job, transport, fixture.store, fixture.settings, () => {});
  assert.ok(await first.start());
  const call = { title: '网页搜索 · 飞书折叠面板', status: '已完成' };
  const initial = { calls: [call], omitted: 0 };
  const updated = {
    calls: [{ ...call, sources: [{ title: '飞书折叠面板文档', url: 'https://open.feishu.cn/document' }] }],
    omitted: 0,
  };
  await first.observe('执行中', '搜索 · 执行中', initial);
  await first.observe('执行中', '搜索 · 执行中', updated);
  await first.observe('执行中', '搜索 · 执行中', updated);
  assert.deepEqual(views.map((view) => view.toolCalls), [initial, updated]);

  const store = fixture.restart();
  const job = store.pending()[0];
  const restored = new RunProgress(job, transport, store, fixture.settings, () => assert.ok(store.current(job)));
  assert.ok(await restored.start());
  assert.equal(await restored.finish('答复'), true);
  assert.equal(views.at(-1)?.title, '已完成');
  assert.equal(views.at(-1)?.answer, '答复');
  assert.deepEqual(views.at(-1)?.toolCalls, updated);
});

test('旧版飞书任务恢复答复时保留已有工具状态', async (t) => {
  const { job, settings, store } = progressFixture(t, 'feishu');
  job.progress = {
    stages: ['已接收', '执行中'],
    tools: '另有 2 个较早的工具调用\n搜索 · 已完成\nunknown_name · 失败',
    receipt: { messageId: 'card' },
  };
  let final: ProgressView | undefined;
  const progress = new RunProgress(job, {
    async start() {},
    async stop() {},
    async reply() {},
    async updateProgress(_message, receipt, view) {
      assert.equal(receipt.messageId, 'card');
      final = view;
      return true;
    },
  }, store, settings, () => {});
  assert.ok(await progress.finish('答复'));
  assert.deepEqual(final?.toolCalls, {
    calls: [{ title: '搜索 #3', status: '已完成' }, { title: '工具 #4', status: '失败' }],
    omitted: 2,
  });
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
