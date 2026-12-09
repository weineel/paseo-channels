import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import { ActionError } from '../server/errors.ts';
import type { ChannelAdapter, Incoming } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';

test('飞书按连接选择表情、文字或关闭回执，表情权限不足时仍发送最终答复', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-receipt-'));
  const store = new Store(dir);
  const actions: string[] = [];
  const adapter: ChannelAdapter = {
    create(credentials, _receive, status) {
      return {
        async start() {
          status('online');
        },
        async stop() {},
        async acknowledge(message, emoji, assertCurrent) {
          assertCurrent?.();
          actions.push([credentials.appId, 'reaction', message.id, emoji].join(':'));
          if (credentials.appId === 'denied') throw new Error('reaction rejected');
          return { reactionId: 'test-reaction' };
        },
        async reply(message, _text, delivery) {
          actions.push([credentials.appId, delivery?.stage, message.id].join(':'));
        },
      };
    },
  };
  const bridge = new Bridge(
    store,
    {
      async resolve(route) {
        assert.equal(route.kind, 'agent');
        return { agentId: route.agentId, workspaceId: 'workspace' };
      },
      async run(agentId) {
        if (agentId === 'failed') throw new ActionError('agent failed');
        return { text: 'done', turnId: 'test-turn' };
      },
    },
    { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cases: Pick<Connection, 'id' | 'receiptFeedback' | 'receiptEmoji' | 'completionReaction'>[] = [
    { id: 'legacy' },
    { id: 'custom', receiptFeedback: 'reaction', receiptEmoji: 'THINKING', completionReaction: true },
    { id: 'denied', completionReaction: true },
    { id: 'text', receiptFeedback: 'text' },
    { id: 'silent', receiptFeedback: 'off', completionReaction: true },
    { id: 'failed', receiptFeedback: 'off', completionReaction: true },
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
  for (const [id, expected] of [
    ['legacy', ['legacy:reaction:m1:OK', 'legacy:answer:m1']],
    ['custom', ['custom:reaction:m1:THINKING', 'custom:answer:m1', 'custom:reaction:m1:DONE']],
    ['denied', ['denied:reaction:m1:OK', 'denied:answer:m1', 'denied:reaction:m1:DONE']],
    ['text', ['text:notice:m1', 'text:answer:m1']],
    ['silent', ['silent:answer:m1', 'silent:reaction:m1:DONE']],
    ['failed', ['failed:answer:m1']],
  ] as const)
    assert.deepEqual(
      actions.filter((action) => action.startsWith(id + ':')),
      expected,
    );
});
