import assert from 'node:assert/strict';
import test from 'node:test';
import { effectiveThreads, readCredentials } from '../client/form.ts';

test('a group using an existing agent keeps shared history even with a stored topic preference', () => {
  assert.equal(effectiveThreads('feishu', true, { kind: 'agent', agentId: 'a', share: false }), false);
  assert.equal(
    effectiveThreads('feishu', true, {
      kind: 'workspace',
      workspaceId: 'w',
      launch: { kind: 'profile', profileId: 'p' },
    }),
    true,
  );
  assert.equal(
    effectiveThreads('discord', true, {
      kind: 'workspace',
      workspaceId: 'w',
      launch: { kind: 'profile', profileId: 'p' },
    }),
    false,
  );
});

test('editing the routing leaves stored credentials alone and requires a complete replacement', () => {
  assert.equal(readCredentials('feishu', {}, true), undefined);
  assert.throws(() => readCredentials('feishu', { appId: 'cli_one' }, true), /App Secret/);
  assert.throws(() => readCredentials('feishu', {}, false), /App ID/);
  assert.deepEqual(readCredentials('feishu', { appId: 'cli_one', appSecret: 'dummy' }, false), {
    appId: 'cli_one',
    appSecret: 'dummy',
  });
});
