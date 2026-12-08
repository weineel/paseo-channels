import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import type { ChannelAdapter, Incoming } from '../shared/channel.ts';

for (const recoverNotice of [true, false]) {
  const scenario = recoverNotice ? '重启后补发成功' : '退避期间在 Paseo 完成审批';
  test('连续拒绝审批提示后记录未确认，' + scenario, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const directory = mkdtempSync(join(tmpdir(), 'channel-permission-reply-'));
    let store = new Store(directory);
    const input: Incoming = {
      id: 'first',
      text: 'first',
      kind: 'dm',
      chatId: 'dm',
      senderId: 'owner',
      mentioned: false,
    };
    store.save(
      {
        id: 'bot',
        name: 'bot',
        channel: 'feishu',
        enabled: true,
        groups: [],
        dmOverrides: [],
        route: { kind: 'agent', agentId: 'agent', share: false },
      },
      { appId: 'app', appSecret: 'fake' },
    );
    store.accept('bot', { ...input, text: store.pair('bot').code });
    store.accept('bot', input);
    store.accept('bot', { ...input, id: 'second', text: 'second' });

    let approved = false;
    let permissionAttempts = 0;
    let polls = 0;
    let answerAttempts = 0;
    const answers: string[] = [];
    let online!: () => void;
    const adapter: ChannelAdapter = {
      create(_credentials, _receive, status) {
        online = () => status('online');
        return {
          async start() {
            online();
          },
          async stop() {},
          async reply(message, text, delivery) {
            if (delivery?.stage === 'permission' && ++permissionAttempts <= 3)
              throw new Error('提示暂时不可送达');
            if (delivery?.stage === 'answer') {
              assert.equal(delivery.sent, 0);
              if (message.id === 'first' && ++answerAttempts === 1) throw new Error('首次答复未送达');
              answers.push(text);
            }
          },
        };
      },
    };
    function openBridge() {
      return new Bridge(
        store,
        {
          async resolve() {
            return { workspaceId: 'ws', agentId: 'agent' };
          },
          async run(_agent, _key, text) {
            if (text === 'first') {
              polls++;
              if (!approved) return { text: '', permission: true, turnId: 'turn1' };
            }
            return { text };
          },
        },
        { feishu: adapter, dingtalk: adapter, telegram: adapter, discord: adapter },
      );
    }
    let bridge = openBridge();
    t.after(async () => {
      await bridge.stop();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const advance = async (ms: number) => {
      t.mock.timers.tick(ms);
      online();
      await setImmediate();
    };
    await bridge.start();
    await setImmediate();
    await advance(15_000);
    await advance(15_000);
    assert.equal(permissionAttempts, 3);
    assert.equal(store.pending()[0].permission, false);
    assert.equal(store.list()[0].lastUnconfirmed, Date.now());

    await bridge.stop();
    store.close();
    store = new Store(directory);
    bridge = openBridge();
    const before = polls;
    await bridge.start();
    await setImmediate();
    assert.ok(polls > before);
    assert.equal(permissionAttempts, 3);
    if (recoverNotice) {
      await advance(60_000);
      assert.equal(permissionAttempts, 4);
      assert.equal(store.pending()[0].permission, true);
    }
    approved = true;
    await advance(4000);
    assert.equal(permissionAttempts, recoverNotice ? 4 : 3);
    assert.equal(store.pending()[0].replyFailures, 1);
    await advance(15_000);
    assert.deepEqual(answers, ['first', 'second']);
    assert.deepEqual(store.pending(), []);
  });
}
