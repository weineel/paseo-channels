import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Bridge } from '../server/bridge.ts';
import type { RunOptions } from '../server/paseo.ts';
import { Store } from '../server/store.ts';
import type { HistoryQuery, Incoming } from '../shared/channel.ts';

async function setup(
  t: TestContext,
  run: (bridge: Bridge, key: string, text: string, options?: RunOptions) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'paseo-channel-history-'));
  const store = new Store(dir);
  const reads: Array<{ chatId: string; threadId?: string; query?: HistoryQuery }> = [];
  const replies: string[] = [];
  const failures: unknown[] = [];
  const adapter = {
    create(_credentials: unknown, _receive: unknown, status: (value: 'online') => void) {
      return {
        async start() { status('online'); },
        async stop() {},
        async reply(_message: Incoming, text: string) { replies.push(text); },
        async readHistory(message: Incoming, query?: HistoryQuery) {
          reads.push({ chatId: message.chatId, threadId: message.threadId, query });
          return {
            status: 'ok' as const,
            messages: [{ id: 'om_before', text: query?.pageToken ? '更早的内容' : '先前的标记历史', createdAt: 10 }],
            nextPageToken: query?.pageToken ? undefined : 'feishu-page-2',
          };
        },
      };
    },
  };
  const bridge = new Bridge(store, {
    async resolve() { return { workspaceId: 'workspace', agentId: 'agent' }; },
    async run(_agent, key, text, _recovering, options) {
      try {
        options?.beforeSubmit?.();
        await run(bridge, key, text, options);
      } catch (error) {
        failures.push(error);
      }
      return { text: '答复' };
    },
  }, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  t.after(async () => {
    await bridge.stop();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  store.save({
    id: 'bot', channel: 'feishu', name: '机器人', enabled: true,
    groups: [{ chatId: 'group', members: [], separateThreads: false }], dmOverrides: [],
    route: { kind: 'workspace', workspaceId: 'workspace', launch: { kind: 'profile', profileId: 'profile' } },
    progressEnabled: false,
  }, { appId: 'cli_fixture', appSecret: 'fixture' });
  store.accept('bot', {
    id: 'pair', kind: 'dm', chatId: 'private', senderId: 'owner', mentioned: false, text: store.pair('bot').code,
  });
  await bridge.start();
  return {
    reads,
    accept(message: Incoming) { assert.equal(store.accept('bot', message), 'queued'); },
    async delivered() {
      for (let i = 0; i < 100 && !replies.includes('答复'); i++) await delay(30);
      assert.ok(replies.includes('答复'));
      if (failures.length) throw failures[0];
    },
  };
}

const request = { id: 'om_request', senderId: 'owner', text: '请继续', sentAt: 20 };

test('话题在派发前带原话题历史，Paseo 用户正文保持为原请求', async (t) => {
  const app = await setup(t, async (_bridge, key, text, options) => {
    assert.equal(text, '请继续');
    assert.match(options?.historyContext ?? '', /先前的标记历史/);
    assert.ok(options?.historyContext?.includes(key));
  });
  app.accept({ ...request, kind: 'group', chatId: 'group', threadId: 'omt_current', mentioned: true });
  await app.delivered();
  assert.deepEqual(app.reads, [{ chatId: 'group', threadId: 'omt_current', query: { preview: true } }]);
});

test('私聊仅在原回合按需读取，续页令牌限于本轮已读取的页面', async (t) => {
  const app = await setup(t, async (bridge, key, _text, options) => {
    assert.ok(options?.historyContext?.includes(key));
    assert.equal(app.reads.length, 0);
    const outside = await bridge.readFeishuHistory('agent', key, async () => false);
    assert.equal(outside.status, 'outside_turn');
    let observations = 0;
    const changed = await bridge.readFeishuHistory('agent', key, async () => ++observations === 1);
    assert.deepEqual(changed, { status: 'outside_turn', messages: [] });
    const check = async () => true;
    const first = await bridge.readFeishuHistory('agent', key, check);
    assert.equal(first.messages[0]?.text, '先前的标记历史');
    assert.ok(first.nextPageToken);
    const invalid = await bridge.readFeishuHistory('agent', key, check, 'feishu-page-from-another-chat');
    assert.equal(invalid.status, 'invalid_page');
    const next = await bridge.readFeishuHistory('agent', key, check, first.nextPageToken);
    assert.equal(next.messages[0]?.text, '更早的内容');
  });
  app.accept({ ...request, kind: 'dm', chatId: 'private', mentioned: false });
  await app.delivered();
  assert.deepEqual(app.reads, [
    { chatId: 'private', threadId: undefined, query: { pageToken: undefined } },
    { chatId: 'private', threadId: undefined, query: { pageToken: undefined } },
    { chatId: 'private', threadId: undefined, query: { pageToken: 'feishu-page-2' } },
  ]);
});
