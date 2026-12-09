import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Incoming } from '../../shared/channel.ts';

test('飞书用当前机器人在原消息添加表情，返回平台回执并遮蔽权限错误中的凭据', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'channel-feishu-reaction-'));
  t.mock.property(process, 'env', { ...process.env, PASEO_HOME: home });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sdk: typeof import('@larksuiteoapi/node-sdk') = createRequire(import.meta.url)(
    '@larksuiteoapi/node-sdk',
  );
  t.mock.method(sdk.WSClient.prototype, 'start', async () => {});
  t.mock.method(sdk.WSClient.prototype, 'close', () => {});
  const warnings: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(...args));

  const sent: { path: string; method?: string; timeout?: number; body: unknown }[] = [];
  let result: unknown = { code: 0, data: { reaction_id: 'platform-reaction-id' } };
  let reject = false;
  const defaults = sdk.defaultHttpInstance.defaults;
  const restoreAdapter = defaults.adapter;
  t.after(() => {
    defaults.adapter = restoreAdapter;
  });
  defaults.adapter = async (config) => {
    const path = new URL(config.url!).pathname;
    let data;
    if (path.includes('/auth/')) data = { code: 0, tenant_access_token: 'fixture', expire: 3600 };
    else if (path.endsWith('/bot/v3/info')) data = { code: 0, bot: { open_id: 'bot' } };
    else {
      sent.push({ path, method: config.method, timeout: config.timeout, body: JSON.parse(config.data) });
      if (reject)
        throw Object.assign(new Error('sensitive SDK message'), {
          code: 'ERR_BAD_REQUEST',
          response: { status: 403, data: { code: 99991672, msg: 'sensitive response' } },
        });
      data = result;
    }
    return { config, data, status: 200, statusText: 'OK', headers: {} };
  };
  const { feishu } = await import('../../server/channels/feishu.ts');
  const transport = feishu.create(
    { appId: 'reaction-test', appSecret: 'fixture' },
    async () => {},
    () => {},
  );
  await transport.start();
  t.after(() => transport.stop());
  const msg: Incoming = {
    id: 'om_event',
    chatId: 'oc_chat',
    threadId: 'omt_thread',
    kind: 'group',
    senderId: 'user',
    mentioned: true,
    text: 'hello',
  };
  assert.ok(transport.acknowledge);
  assert.deepEqual(await transport.acknowledge(msg, 'OK'), { reactionId: 'platform-reaction-id' });
  assert.deepEqual(sent, [
    {
      path: '/open-apis/im/v1/messages/om_event/reactions',
      method: 'post',
      timeout: 4000,
      body: { reaction_type: { emoji_type: 'OK' } },
    },
  ]);
  assert.deepEqual(warnings, []);

  const revoked = Error('permission revoked');
  await assert.rejects(
    transport.acknowledge(msg, 'THINKING', () => {
      throw revoked;
    }),
    (error) => error === revoked,
  );
  assert.equal(sent.length, 1);

  for (const failure of [{ code: 99991672, msg: 'sensitive response' }, { code: 0, data: {} }, null]) {
    result = failure;
    reject = failure === null;
    await assert.rejects(transport.acknowledge(msg, 'THUMBSUP'), {
      message: '飞书表情回应失败，请检查表情权限和原消息状态',
    });
  }
  assert.equal(sent.length, 4);
  assert.ok(sent.every((item) => item.path.endsWith('/reactions')));
  assert.deepEqual(warnings, [
    '[paseo-channel] feishu reaction failed (99991672)',
    '[paseo-channel] feishu reaction failed',
    '[paseo-channel] feishu reaction failed (ERR_BAD_REQUEST, 403, 99991672)',
  ]);
  await transport.stop();
  await assert.rejects(transport.acknowledge(msg, 'OK'), /连接已停止/);
  assert.equal(sent.length, 4);
});
