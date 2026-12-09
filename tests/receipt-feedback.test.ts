import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import { ActionError, ReactionRejectedError } from '../server/errors.ts';
import type { ChannelAdapter, Incoming, ProgressToolCalls } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';

test('飞书按连接选择表情、文字或关闭回执，表情权限不足时仍发送最终答复', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-receipt-'));
  const store = new Store(dir);
  const actions: string[] = [];
  const toolCalls = { calls: [{ title: '读取文件 · README.md', status: '已完成' }], omitted: 0 };
  const inlineTools = new Map<string, ProgressToolCalls | undefined>();
  const adapter: ChannelAdapter = {
    create(credentials, _receive, status) {
      return {
        async start() {
          status('online');
        },
        async stop() {},
        async startProgress(message) {
          actions.push([credentials.appId, 'progress', message.id].join(':'));
          if (credentials.appId === 'partialCleanup') return;
          return { messageId: 'card' };
        },
        async updateProgress(message, _, view) {
          if (view.answer) {
            actions.push([credentials.appId, 'inline', message.id].join(':'));
            inlineTools.set(credentials.appId, view.toolCalls);
          }
          return true;
        },
        async acknowledge(message, emoji, assertCurrent) {
          assertCurrent?.();
          actions.push([credentials.appId, 'reaction', message.id, emoji].join(':'));
          if (credentials.appId === 'denied') throw new ReactionRejectedError('reaction rejected');
          if (credentials.appId === 'retryDone' && emoji === 'DONE' &&
              actions.filter((item) => item === 'retryDone:reaction:m1:DONE').length === 1)
            throw new Error('限流');
          return { reactionId: 'test-reaction' };
        },
        async reply(message, _text, delivery) {
          actions.push([credentials.appId, delivery?.stage, message.id].join(':'));
          delivery?.receipt?.({ messageId: 'reply-' + delivery.stage });
        },
        async removeReaction(_, id) {
          actions.push(credentials.appId + ':remove:' + id);
          if (credentials.appId === 'partialCleanup') throw new Error('表情权限被撤回');
        },
        async removeNotice(_, receipt) { actions.push(credentials.appId + ':remove:' + receipt.messageId); },
      };
    },
  };
  const makeBridge = () => new Bridge(
    store,
    {
      async resolve(route) {
        assert.equal(route.kind, 'agent');
        return { agentId: route.agentId, workspaceId: 'workspace' };
      },
      async run(agentId, _messageId, _text, _recovering, options) {
        if (agentId === 'failed') throw new ActionError('agent failed');
        await options?.onProgress?.(undefined, '读取文件 · 已完成', options.includeToolDetails ? toolCalls : undefined);
        return { text: 'done', turnId: 'test-turn' };
      },
    },
    { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter },
  );
  let bridge = makeBridge();
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cases: (Partial<Connection> & {id: string})[] = [
    { id: 'legacy' },
    { id: 'custom', receiptFeedback: 'reaction', receiptEmoji: 'THINKING', removeStartReceipt: false, answerPlacement: 'reply' },
    { id: 'denied', completionReaction: true },
    { id: 'text', receiptFeedback: 'text' },
    { id: 'silent', receiptFeedback: 'off', completionReaction: true, progressDetail: 'stages' },
    { id: 'failed', receiptFeedback: 'off', completionReaction: true },
    { id: 'direct', progressEnabled: false },
    { id: 'quiet', progressEnabled: false, receiptFeedback: 'text', completionReaction: false },
  ];
  const message: Incoming = {
    id: 'm1',
    kind: 'dm',
    chatId: 'dm',
    senderId: 'owner',
    mentioned: false,
    text: 'ping',
  };
  for (const config of cases) {
    store.save(
      {
        name: config.id,
        channel: 'feishu',
        enabled: true,
        groups: [],
        dmOverrides: [],
        route: { kind: 'agent', agentId: config.id, share: false },
        ...config,
      },
      { appId: config.id, appSecret: 'fixture' },
    );
    assert.equal(store.accept(config.id, { ...message, text: store.pair(config.id).code }), 'paired');
    store.accept(config.id, message);
    assert.equal(store.accept(config.id, message), undefined);
  }
  await bridge.start();
  await t.waitFor(() => assert.equal(store.pending().length, 0));
  assert.deepEqual(inlineTools.get('legacy'), toolCalls);
  assert.equal(inlineTools.get('silent'), undefined);
  for (const [id, expected] of [
    ['legacy', ['legacy:reaction:m1:Typing', 'legacy:progress:m1', 'legacy:inline:m1', 'legacy:reaction:m1:DONE', 'legacy:remove:test-reaction']],
    ['custom', ['custom:reaction:m1:THINKING', 'custom:progress:m1', 'custom:answer:m1', 'custom:reaction:m1:DONE']],
    ['denied', ['denied:reaction:m1:Typing', 'denied:progress:m1', 'denied:inline:m1', 'denied:reaction:m1:DONE']],
    ['text', ['text:progress:m1', 'text:notice:m1', 'text:inline:m1', 'text:reaction:m1:DONE', 'text:remove:reply-notice']],
    ['silent', ['silent:progress:m1', 'silent:inline:m1', 'silent:reaction:m1:DONE']],
    ['failed', ['failed:progress:m1', 'failed:inline:m1']],
    ['direct', ['direct:reaction:m1:Typing', 'direct:answer:m1', 'direct:reaction:m1:DONE', 'direct:remove:test-reaction']],
    ['quiet', ['quiet:answer:m1']],
  ] as const)
    assert.deepEqual(
      actions.filter((action) => action.startsWith(id + ':')),
      expected,
    );

  for (const id of ['partialCleanup', 'retryDone']) {
    store.save({
      id, name: id, channel: 'feishu', enabled: true, dmOverrides: [], groups: [],
      route: { kind: 'agent', agentId: id, share: false },
    }, { appId: id, appSecret: 'fixture' });
    store.accept(id, { ...message, text: store.pair(id).code });
    store.accept(id, message);
  }
  await bridge.stop();
  bridge = makeBridge();
  await bridge.start();
  await t.waitFor(() => assert.ok(actions.includes('partialCleanup:remove:reply-notice')));
  await t.waitFor(() => assert.ok(actions.includes('retryDone:remove:test-reaction')));
  await bridge.stop();
  bridge = makeBridge();
  await bridge.start();
  await t.waitFor(() => assert.equal(actions.filter((a) => a === 'retryDone:reaction:m1:DONE').length, 2));
  assert.equal(actions.filter((a) => a === 'retryDone:inline:m1').length, 1);
  assert.equal(actions.filter((a) => a === 'partialCleanup:remove:reply-notice').length, 1);
});

test('首次平台请求中断后重启，原请求沿用开始处理时的连接设置', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-feedback-restart-'));
  const store = new Store(dir);
  let signalEntered!: () => void;
  let interrupt!: () => void;
  const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
  const interrupted = new Promise<void>((resolve) => { interrupt = resolve; });
  const seen: string[] = [];
  const adapter: ChannelAdapter = {
    create(_credentials, _receive, status) {
      return {
        async start() { status('online'); },
        async stop() {},
        async acknowledge(_, emoji) {
          seen.push(emoji);
          if (seen.length === 1) {
            signalEntered();
            await interrupted;
            throw new Error('连接中断');
          }
          return { reactionId: 'reaction' };
        },
        async reply() {},
      };
    },
  };
  const settings: Connection = {
    id: 'bot', name: 'bot', enabled: true, channel: 'feishu', groups: [], dmOverrides: [],
    route: { kind: 'agent', agentId: 'agent', share: false },
    progressEnabled: false, completionReaction: false,
  };
  const bridge = new Bridge(store, {
    async resolve() { return { agentId: 'agent', workspaceId: 'w' }; },
    async run() { return { turnId: 't', text: 'done' }; },
  }, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  t.after(async () => {
    interrupt();
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.save(settings, { appId: 'bot', appSecret: 'fixture' });
  const message: Incoming = { id: 'm', chatId: 'dm', kind: 'dm', senderId: 'owner', mentioned: false, text: 'test' };
  store.accept('bot', { ...message, text: store.pair('bot').code });
  store.accept('bot', message);
  await bridge.start();
  await entered;
  const stopping = bridge.stop();
  interrupt();
  await stopping;
  store.save({ ...settings, receiptEmoji: 'THINKING', completionReaction: true });
  await bridge.start();
  await t.waitFor(() => assert.equal(store.pending().length, 0));
  assert.deepEqual(seen, ['Typing', 'Typing']);
});
