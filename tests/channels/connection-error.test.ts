import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { PLUGIN_ID } from '../../shared/identity.ts';
import { listRpc } from '../../shared/rpc.ts';
import type { ChannelAdapter } from '../../shared/channel.ts';
import type { Connection } from '../../shared/model.ts';
import { PaseoUnavailableError } from '../../server/errors.ts';

test('飞书初始化、身份验证和长连接故障通过设置 RPC 返回安全诊断', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'channel-connection-error-'));
  const plugin = join(home, 'plugin');
  const sdkPath = join(plugin, 'node_modules', '@larksuiteoapi', 'node-sdk', 'index.js');
  const sdkEntry = join(dirname(sdkPath), 'sdk.cjs');
  t.mock.property(process, 'env', { ...process.env, PASEO_HOME: home });
  t.mock.method(console, 'warn', () => {});
  const { Bridge } = await import('../../server/bridge.ts');
  const { Store } = await import('../../server/store.ts');
  const { feishu } = await import('../../server/channels/feishu.ts');
  const store = new Store(join(home, 'data'));
  const bridge = new Bridge(
    store,
    {
      async resolve() { throw new Error('unused'); },
      async run() { throw new Error('unused'); },
    },
    { feishu, dingtalk: feishu, discord: feishu, telegram: feishu },
  );
  t.after(async () => {
    try {
      await bridge.stop();
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ plugins: { [PLUGIN_ID]: { source: 'directory', path: plugin } } }),
  );
  mkdirSync(dirname(sdkPath), { recursive: true });
  writeFileSync(sdkPath, "module.exports = require('./sdk.cjs');");
  const spec = {
    id: 'bot',
    name: 'test bot',
    channel: 'feishu' as const,
    enabled: true,
    groups: [],
    dmOverrides: [],
  };
  const read = () => listRpc.output.parse(bridge.list())[0];
  const save = (appSecret: string) =>
    bridge.save(spec, { appId: 'app', appSecret }, bridge.list()[0]?.revision ?? null);
  await bridge.start();
  await save('fixture-secret');
  await setImmediate();
  assert.equal(read().status, 'error');
  assert.deepEqual(read().connectionError, { stage: 'sdk', codes: ['MODULE_NOT_FOUND'] });

  writeFileSync(sdkEntry, `
    const sockets = [];
    class Client {
      constructor({ appSecret }) { this.secret = appSecret; }
      async request() {
        if (this.secret === 'fixture-secret') {
          throw Object.assign(new Error(this.secret), {
            code: this.secret,
            response: { status: 403, data: { code: 99991672, msg: this.secret } },
          });
        }
        return { code: 0, bot: { open_id: 'bot' } };
      }
    }
    class EventDispatcher {
      register() { return this; }
    }
    class WSClient {
      constructor(opts) { sockets.push(opts); }
      async start() {}
      close() {}
    }
    module.exports = { Client, EventDispatcher, WSClient, sockets, LoggerLevel: { fatal: 0 } };
  `);
  await save('fixture-secret');
  await setImmediate();
  assert.equal(read().status, 'error');
  assert.deepEqual(read().connectionError, { stage: 'identity', codes: [403, 99991672] });
  assert.doesNotMatch(JSON.stringify(read()), /fixture-secret/);

  await save('fixture-valid');
  await setImmediate();
  const { sockets } = createRequire(import.meta.url)(sdkPath);
  assert.equal(read().status, 'connecting');
  const socket: { onError(error: Error): void; onReady(): void } = sockets[0];
  socket.onError(new Error('pullConnectConfig failed: code=1000040351, msg=fixture-valid'));
  assert.equal(read().status, 'error');
  assert.deepEqual(read().connectionError, { stage: 'socket', codes: [1000040351] });
  assert.doesNotMatch(JSON.stringify(read()), /fixture-valid/);
  socket.onReady();
  assert.equal(read().status, 'online');
  assert.equal(read().connectionError, undefined);
});

for (const phase of ['resolve', 'upload']) test('宿主连续连接失败时保留原话题，设置显示派发阻塞并在恢复后清除 ' + phase, async (t) => {
  const { Bridge } = await import('../../server/bridge.ts');
  const { Store } = await import('../../server/store.ts');
  const dir = mkdtempSync(join(tmpdir(), 'channel-dispatch-error-'));
  const store = new Store(dir);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let available = false;
  const bindingKeys: string[] = [];
  const replies: Array<string | undefined> = [];
  const adapter: ChannelAdapter = {
    create(_credentials, _receive, status) {
      return {
        async start() { status('online'); },
        async stop() {},
        async downloadAttachment() {
          return { fileName: 'example.txt', bytes: Buffer.from('123'), mimeType: 'text/plain' };
        },
        async reply(message, _text, delivery) {
          if (delivery?.stage === 'answer') replies.push(message.threadId);
        },
      };
    },
  };
  const bridge = new Bridge(store, {
    async resolve(_route, _title, key) {
      bindingKeys.push(key);
      if (!available && phase === 'resolve') throw new PaseoUnavailableError(new Error('private socket detail'));
      return { agentId: key, workspaceId: 'test' };
    },
    async uploadAttachment(content) {
      if (!available) throw new PaseoUnavailableError(new Error('private socket detail'));
      return { type: 'uploaded_file', id: '1', path: '/fixture/example.txt', size: 3,
        fileName: content.fileName, mimeType: content.mimeType };
    },
    async run(_agent, _key, _text, _recovering, options) {
      if (phase === 'upload') assert.equal(options?.files?.length, 1);
      return { text: 'done' };
    },
  }, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  t.after(async () => {
    try {
      await bridge.stop();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const config: Connection = {
    id: 'bot', name: 'Test', channel: 'feishu', enabled: true,
    route: { kind: 'workspace', workspaceId: 'test', launch: { kind: 'profile', profileId: 'test' } },
    groups: [{ chatId: 'chat', members: [], separateThreads: true }], dmOverrides: [],
    progressEnabled: false, receiptFeedback: 'off', completionReaction: false,
  };
  store.save(config, { appId: 'test', appSecret: 'fixture' });
  const owner = { kind: 'dm', id: 'pair', senderId: 'owner', chatId: 'dm', mentioned: false } as const;
  assert.equal(store.accept(config.id, { ...owner, text: store.pair(config.id).code }), 'paired');
  const message = { ...owner, kind: 'group', id: 'trigger', chatId: 'chat', mentioned: true, threadId: 'topic', text: 'Test' } as const;
  assert.equal(store.accept(config.id, phase === 'upload'
    ? { ...message, attachments: [{ type: 'file', key: 'file_1' }] } : message), 'queued');
  const read = () => listRpc.output.parse(bridge.list())[0];
  await bridge.start();
  await setImmediate();
  assert.equal(read().dispatchBlocked, undefined);

  async function wakeRetry() {
    now += 15_000;
    await bridge.save(config, undefined, read().revision);
    await setImmediate();
  }
  await wakeRetry();
  assert.equal(read().status, 'online');
  assert.equal(read().dispatchBlocked, true);
  assert.equal(store.pending().length, 1);
  assert.doesNotMatch(JSON.stringify(read()), /private socket detail/);
  assert.deepEqual(replies, []);

  available = true;
  await wakeRetry();
  assert.equal(read().dispatchBlocked, undefined);
  assert.equal(store.pending().length, 0);
  assert.equal(bindingKeys.length, phase === 'resolve' ? 3 : 1);
  assert.equal(new Set(bindingKeys).size, 1);
  assert.deepEqual(replies, ['topic']);
  assert.equal(store.accept(config.id, message), undefined);
});
