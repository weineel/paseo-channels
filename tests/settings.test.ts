import assert from 'node:assert/strict';
import test from 'node:test';
import { effectiveThreads, readCredentials } from '../client/form.ts';
import { messages, SettingsError, type SettingsTranslator } from '../client/i18n.ts';
import { PluginTranslationRuntime } from '../node_modules/@getpaseo/plugin/dist/client/translations.js';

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
  const runtime = new PluginTranslationRuntime({ getLocale: () => 'en', subscribe: () => () => {} });
  const t: SettingsTranslator = (key, ...args) => runtime.t(messages, key, ...args);
  try {
    assert.equal(readCredentials('feishu', {}, true), undefined);
    assert.throws(
      () => readCredentials('feishu', { appId: 'cli_one' }, true),
      (error) => error instanceof SettingsError && error.translate(t) === 'Enter App Secret.',
    );
    assert.throws(
      () => readCredentials('feishu', {}, false),
      (error) => error instanceof SettingsError && error.translate(t) === 'Enter App ID.',
    );
    assert.deepEqual(readCredentials('feishu', { appId: 'cli_one', appSecret: 'dummy' }, false), {
      appId: 'cli_one',
      appSecret: 'dummy',
    });
  } finally {
    runtime.dispose();
  }
});
