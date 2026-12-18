import assert from 'node:assert/strict';
import test from 'node:test';
import type { SubscriptionEvent } from '@getpaseo/plugin';
import { createBot } from '../server/create-bot.ts';
import { botCreation } from '../shared/rpc.ts';

const input = { channel: 'feishu', name: '' } as const;

function subscriber() {
  const controller = new AbortController();
  const events: SubscriptionEvent<typeof botCreation>[] = [];
  return {
    controller,
    signal: controller.signal,
    events,
    async push(event: SubscriptionEvent<typeof botCreation>) {
      events.push(botCreation.event.parse(event));
    },
  };
}

test('已取消的创建请求不再启动平台注册', async () => {
  const client = subscriber();
  client.controller.abort();
  let started = false;
  await createBot(input, client, async () => {
    started = true;
    throw new Error('unexpected registration');
  });
  assert.equal(started, false);
  assert.deepEqual(client.events, []);
});

test('等待授权时取消会通知 SDK，并丢弃迟到的创建码和凭据', async () => {
  const client = subscriber();
  let sdkSignal: AbortSignal | undefined;
  await createBot(input, client, async options => {
    sdkSignal = options.signal;
    client.controller.abort();
    options.onQRCodeReady({ url: 'https://accounts.feishu.cn/test', expireIn: 60 });
    return { client_id: 'late', client_secret: 'stale' };
  });
  assert.equal(sdkSignal?.aborted, true);
  assert.deepEqual(client.events, []);
});

test('创建码过期只通知发起者刷新，不返回平台错误中的敏感信息', async () => {
  const client = subscriber();
  await createBot(input, client, async options => {
    options.onQRCodeReady({ url: 'https://accounts.feishu.cn/test', expireIn: 60 });
    throw { code: 'expired_token', description: 'sensitive details' };
  });
  assert.equal(client.events[0]?.kind, 'code');
  assert.deepEqual(client.events.slice(1), [{ kind: 'error', reason: 'expired' }]);
});

test('两个同名草稿并发创建并逆序完成，各自只收到自己的凭据', async () => {
  const first = subscriber();
  const second = subscriber();
  let finishFirst!: () => void;
  const request = createBot(input, first, async () => {
    await new Promise<void>(resolve => { finishFirst = resolve; });
    return { client_id: 'a', client_secret: 'first' };
  });
  await createBot(input, second, async () => ({ client_id: 'b', client_secret: 'second' }));
  assert.deepEqual(first.events, []);
  finishFirst();
  await request;
  assert.deepEqual(first.events, [{ kind: 'credentials', appId: 'a', appSecret: 'first' }]);
  assert.deepEqual(second.events, [{ kind: 'credentials', appId: 'b', appSecret: 'second' }]);
});
