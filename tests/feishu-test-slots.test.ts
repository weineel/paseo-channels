import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Store } from '../server/store.ts';
import { resolveFeishuSlots } from '../scripts/feishu-test-slots.ts';

test('飞书联调按 App ID 复用通过设置创建的连接，并为新应用保留独立位置', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-feishu-slots-'));
  const store = new Store(dir);
  const db = new DatabaseSync(join(dir, 'channel.sqlite'), { readOnly: true });
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.save(
    {
      id: 'created-in-settings',
      name: '飞书测试',
      channel: 'feishu',
      enabled: false,
      groups: [],
      dmOverrides: [],
    },
    { appId: 'existing-test-app', appSecret: 'previous-test-secret' },
  );
  for (const [filename, appId] of [
    ['feishu-test.json', 'existing-test-app'],
    ['feishu-test-2.json', 'new-test-app'],
  ]) {
    writeFileSync(join(dir, filename), JSON.stringify({ appId, appSecret: 'test-only-secret' }), {
      mode: 0o600,
    });
  }
  const slots = await resolveFeishuSlots(dir, db, 'import');
  assert.deepEqual(
    slots.map(({ slot, id }) => ({ slot, id })),
    [
      { slot: 'feishu-test-1', id: 'created-in-settings' },
      { slot: 'feishu-test-2', id: 'feishu-test-2' },
    ],
  );
  assert.equal(store.list()[0].id, 'created-in-settings');
  assert.equal(slots[0].credentials?.appId, 'existing-test-app');

  store.save(
    { ...store.list()[0], id: slots[1].id },
    { appId: 'another-test-app', appSecret: 'test-only-secret' },
  );
  const selected = await resolveFeishuSlots(dir, db, 'select');
  assert.equal(selected[0].id, 'created-in-settings');
  assert.notEqual(selected[1].id, 'feishu-test-2');
  assert.ok(selected.every(({ credentials }) => credentials === undefined));

  writeFileSync(join(dir, 'feishu-test.json'), 'malformed');
  assert.equal((await resolveFeishuSlots(dir, db, 'read'))[0].id, 'feishu-test-1');
  await assert.rejects(resolveFeishuSlots(dir, db, 'import'), SyntaxError);
});
