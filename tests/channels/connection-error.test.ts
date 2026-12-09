import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { PLUGIN_ID } from '../../shared/identity.ts';
import { listRpc } from '../../shared/rpc.ts';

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
