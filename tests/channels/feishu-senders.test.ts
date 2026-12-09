import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { PLUGIN_ID } from '../../shared/identity.ts';

test('Feishu sender names share the DM lookup cache and fall back to the ID when unavailable', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'feishu-senders-'));
  let stop: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await stop?.();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  t.mock.property(process, 'env', { ...process.env, PASEO_HOME: home });
  const sdkPath = join(home, 'node_modules', '@larksuiteoapi', 'node-sdk', 'index.js');
  mkdirSync(dirname(sdkPath), { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    plugins: { [PLUGIN_ID]: { source: 'directory', path: home } },
  }));
  writeFileSync(sdkPath, `
    const contacts = [];
    const tokenRequests = [];
    const defaultHttpInstance = {
      async post(url, _body, options) {
        tokenRequests.push({ url, options });
        return { tenant_access_token: 'fixture-only' };
      }
    };
    class Client {
      constructor({ httpInstance = defaultHttpInstance }) { this.httpInstance = httpInstance; }
      async request(options) {
        if (options.url === '/open-apis/bot/v3/info') {
          await this.httpInstance.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {});
          return { code: 0, bot: { open_id: 'ou_bot' } };
        }
        contacts.push(options);
        if (options.url.includes('/ou_unknown?')) return { code: 99991672, data: { user: { name: 'Ignored' } } };
        if (options.url.includes('/ou_blank?')) return { code: 0, data: { user: { name: '   ' } } };
        if (options.url.includes('/ou_failure?')) throw new Error('fixture-secret');
        if (options.url.includes('/ou_timeout')) return new Promise(() => {});
        return { code: 0, data: { user: { name: '  测试用户  ' } } };
      }
    }
    class EventDispatcher { register() { return this; } }
    class WSClient { async start() {} close() {} }
    module.exports = { Client, EventDispatcher, WSClient, contacts, tokenRequests, defaultHttpInstance, LoggerLevel: { fatal: 0 } };
  `);
  const { feishu } = await import('../../server/channels/feishu.ts');
  const transport = feishu.create({ appId: 'fixture-app', appSecret: 'fixture-secret' }, async () => {}, () => {});
  stop = () => transport.stop();
  assert.ok(transport.senderName && transport.chatName);
  assert.equal(await transport.senderName('ou_before_start'), undefined);
  await transport.start();

  const senderId = 'ou_a/b';
  const conversation = { kind: 'dm' as const, chatId: 'oc_dm', senderId };
  assert.deepEqual(await Promise.all([
    transport.senderName(senderId),
    transport.chatName(conversation),
    transport.senderName(senderId),
  ]), ['测试用户', '测试用户', '测试用户']);
  assert.equal(await transport.senderName(senderId), '测试用户');
  const { contacts, tokenRequests }: {
    contacts: { method: string; url: string; timeout: number; signal: AbortSignal }[];
    tokenRequests: { url: string; options?: { timeout: number; signal: AbortSignal } }[];
  } = createRequire(import.meta.url)(sdkPath);
  assert.ok((tokenRequests[0].options?.timeout ?? 0) > 0);
  assert.ok(tokenRequests[0].options?.signal instanceof AbortSignal);
  assert.deepEqual(contacts.map(({ method, url, timeout }) => ({ method, url, timeout })), [{
    method: 'GET', url: '/open-apis/contact/v3/users/ou_a%2Fb?user_id_type=open_id', timeout: 700,
  }]);

  assert.equal(await transport.senderName('ou_unknown'), undefined);
  assert.equal(await transport.senderName('ou_blank'), undefined);
  assert.equal(await transport.senderName('ou_failure'), undefined);
  assert.equal(await transport.senderName('ou_unknown'), undefined);
  assert.equal(contacts.length, 4);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const beforeTimeout = contacts.length;
  const pending = Array.from({ length: 8 }, (_, index) => transport.senderName!('ou_timeout_' + index));
  t.mock.timers.tick(700);
  assert.deepEqual(await Promise.all(pending), Array(8).fill(undefined));
  assert.equal(contacts.length, beforeTimeout + 8);
  assert.ok(contacts.slice(beforeTimeout).every(({ signal }) => signal.aborted));
  assert.equal(await transport.senderName('ou_at_capacity'), undefined);
  assert.equal(contacts.length, beforeTimeout + 8);
  await transport.stop();
  assert.equal(await transport.senderName(senderId), undefined);
});

test('Feishu discovers a sender who only mentions this bot in a text group message', async () => {
  const { feishuMessage } = await import('../../server/channels/feishu.ts');
  const event = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: {
      message_type: 'text',
      message_id: 'om_mention',
      chat_type: 'group',
      chat_id: 'oc_group',
      content: JSON.stringify({ text: '@_user_1' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '助手' }],
    },
  };
  assert.deepEqual(feishuMessage(event, 'ou_bot'), {
    id: 'om_mention', senderId: 'ou_user', chatId: 'oc_group', kind: 'group', mentioned: true,
    text: '', threadId: undefined,
  });
  assert.equal(feishuMessage(event, 'ou_other_bot'), null);
  assert.equal(feishuMessage({ ...event, message: { ...event.message, chat_type: 'p2p' } }, 'ou_bot'), null);
});
