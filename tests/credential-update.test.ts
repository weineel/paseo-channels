import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import type { ChannelAdapter, Credentials } from '../shared/channel.ts';
import type { Connection } from '../shared/model.ts';

test('首次令牌无效后可从设置更新并重连，已验证的机器人身份始终保留', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-rotate-'));
  const store = new Store(dir);
  const verify = async ({ token }: Credentials) => {
    if (token === 'initial-invalid') throw new Error('凭据无效');
    return token === 'another-bot' ? 'different-user' : 'same-user';
  };
  const adapter: ChannelAdapter = {
    identify: verify,
    create(credentials, _receive, status, identified) {
      return {
        async start() {
          const id = await verify(credentials);
          identified?.(id);
          status('online');
        },
        async stop() {},
        async reply() {},
      };
    },
  };
  const bridge = new Bridge(
    store,
    {
      async resolve() {
        throw new Error('unused');
      },
      async run() {
        throw new Error('unused');
      },
    },
    { discord: adapter, telegram: adapter, feishu: adapter, dingtalk: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const spec: Connection = {
    id: 'test',
    channel: 'telegram',
    name: 'token test',
    enabled: true,
    groups: [],
    dmOverrides: [],
  };
  await bridge.start();
  const saved = await bridge.save(spec, { token: 'initial-invalid' }, null);
  assert.ok(saved);
  assert.equal(saved.revision, bridge.list()[0].revision);
  assert.equal(saved.hasCredentials, true);
  assert.doesNotMatch(JSON.stringify(saved), /initial-invalid/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bridge.list()[0].status, 'error');
  await bridge.save(spec, { token: 'first-valid' }, bridge.list()[0].revision);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bridge.list()[0].status, 'online');
  assert.equal(store.remoteIdentity('test'), 'same-user');
  await bridge.save(spec, { token: 'rotated' }, bridge.list()[0].revision);
  await assert.rejects(bridge.save(spec, { token: 'another-bot' }, bridge.list()[0].revision), /身份/);
  assert.deepEqual(store.credentials('test'), { token: 'rotated' });
  assert.equal(bridge.list()[0].status, 'online');
});
