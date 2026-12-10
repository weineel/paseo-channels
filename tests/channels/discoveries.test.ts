import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import type { ChannelAdapter, Incoming } from '../../shared/channel.ts';
import { discoveriesRpc, ownerNameRpc, pairRpc, recentSendersRpc, saveRpc } from '../../shared/rpc.ts';

test('刷新最近的飞书群会解析尚未启用的群，权限不足时保留群 ID', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'channel-discoveries-'));
  let cleanup: (() => void | Promise<void>) | undefined;
  t.after(async () => {
    try {
      await cleanup?.();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  t.mock.property(process, 'env', { ...process.env, PASEO_HOME: home });
  const { adapters } = await import('../../server/channels/index.ts');
  const { PaseoHost } = await import('../../server/paseo.ts');
  const { default: contribute } = await import('../../index.server.ts');
  const resolve = t.mock.method(PaseoHost.prototype, 'resolve', () => { throw new Error('unused'); });
  const run = t.mock.method(PaseoHost.prototype, 'run', () => { throw new Error('unused'); });
  const secret = 'fixture-secret';
  const names = new Map([['oc_known', '研发团队'], ['oc_configured', '手动配置的群']]);
  const lookups: string[] = [];
  const senderLookups: string[] = [];
  const replies: string[] = [];
  let denyOwnerName = false;
  let emit: (message: Incoming) => Promise<void> = async () => { throw new Error('transport missing'); };
  t.mock.property(adapters, 'feishu', {
    create(credentials, receive, status) {
      assert.equal(credentials.appSecret, secret);
      emit = receive;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply(message) { replies.push(message.id); },
        async chatName(message) {
          assert.equal(message.kind, 'group');
          lookups.push(message.chatId);
          if (!names.has(message.chatId)) throw new Error(`permission denied: ${secret}`);
          return names.get(message.chatId);
        },
        async senderName(senderId: string) {
          senderLookups.push(senderId);
          if (senderId === 'owner' && !denyOwnerName) return ' 李同事 ';
          if (senderId === 'alice') return ' Alice Chen ';
          if (senderId === 'bob' || senderId === 'owner') throw new Error(`permission denied: ${secret}`);
        },
      };
    },
  } satisfies ChannelAdapter);
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const server: Pick<PluginServerContext, 'handle' | 'addHook'> = {
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook() { return () => {}; },
  };
  cleanup = contribute(server as PluginServerContext);
  function invoke(name: string, input: unknown): unknown {
    const handler = handlers.get(name);
    assert.ok(handler);
    return Reflect.apply(handler, undefined, [input]);
  }

  const bot = 'fixture-bot';
  await invoke(saveRpc.name, {
    connection: {
      id: bot, name: '测试机器人', channel: 'feishu', enabled: true,
      groups: ['oc_configured', 'oc_no_scope'].map((chatId) => ({ chatId, members: [], separateThreads: false })),
      dmOverrides: [],
      route: { kind: 'agent', agentId: 'fixture-agent', share: false },
    },
    expectedRevision: null,
    credentials: { appId: 'fixture-app', appSecret: secret },
  });
  assert.equal(ownerNameRpc.output.parse(await invoke(ownerNameRpc.name, { id: bot })).owner, undefined);
  const { code } = pairRpc.output.parse(await invoke(pairRpc.name, { id: bot }));
  await emit({ id: 'pair', chatId: 'private', senderId: 'owner', kind: 'dm', mentioned: false, text: code });
  for (const [id, chatId, senderId] of [
    ['one', 'oc_known', 'alice'], ['two', 'oc_known', 'bob'], ['three', 'oc_hidden', 'carol'],
  ]) {
    await emit({ id, chatId, senderId, kind: 'group', mentioned: true, text: 'fixture message' });
  }
  assert.equal(lookups.length, 0);

  const recent = async (includeConfigured?: boolean) => {
    const result = await invoke(discoveriesRpc.name, includeConfigured ? { id: bot, includeConfigured } : { id: bot });
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret|fixture message|owner/);
    return discoveriesRpc.output.parse(result);
  };
  const initial = await recent();
  assert.deepEqual(
    initial.filter((row) => row.chatId === 'oc_known').map((row) => row.name),
    ['研发团队', '研发团队'],
  );
  assert.deepEqual(initial.find((row) => row.chatId === 'oc_hidden'), {
    chatId: 'oc_hidden', name: 'oc_hidden', senderId: 'carol',
  });
  assert.equal(lookups.filter((id) => id === 'oc_known').length, 1);
  assert.ok(!lookups.includes('oc_configured'));

  names.delete('oc_known');
  for (const senderId of ['alice', 'bob']) {
    await emit({
      id: `later-${senderId}`, chatId: 'oc_known', senderId,
      kind: 'group', mentioned: true, text: 'fixture message',
    });
  }
  names.set('oc_hidden', '测试项目');
  const refreshed = await recent(true);
  assert.deepEqual(
    refreshed.filter((row) => row.chatId === 'oc_known').map((row) => row.name),
    ['研发团队', '研发团队'],
  );
  assert.equal(refreshed.find((row) => row.chatId === 'oc_hidden')?.name, '测试项目');
  assert.deepEqual(refreshed.find((row) => row.chatId === 'oc_configured'), {
    chatId: 'oc_configured', name: '手动配置的群',
  });
  assert.deepEqual(refreshed.find((row) => row.chatId === 'oc_no_scope'), {
    chatId: 'oc_no_scope', name: 'oc_no_scope',
  });
  assert.equal(lookups.filter((id) => id === 'oc_known').length, 1);
  const senderIds = recentSendersRpc.output.parse(
    await invoke(recentSendersRpc.name, { id: bot, includeNames: false }),
  );
  assert.deepEqual(senderIds.map(({ senderId }) => senderId).sort(), ['alice', 'bob', 'carol']);
  assert.ok(senderIds.every(({ name }) => name === undefined));
  assert.deepEqual(senderLookups, []);
  const senders = recentSendersRpc.output.parse(await invoke(recentSendersRpc.name, { id: bot }));
  const senderNames = senders
    .map(({ senderId, name }) => ({ senderId, name }))
    .sort((a, b) => a.senderId.localeCompare(b.senderId));
  assert.deepEqual(senderNames, [
    { senderId: 'alice', name: 'Alice Chen' },
    { senderId: 'bob', name: undefined },
    { senderId: 'carol', name: undefined },
  ]);
  assert.ok(senders.every(({ seenAt }) => Number.isInteger(seenAt)));
  assert.deepEqual(senderLookups.sort(), ['alice', 'bob', 'carol']);
  assert.deepEqual(await invoke(recentSendersRpc.name, { id: 'another-bot' }), []);
  assert.doesNotMatch(JSON.stringify(senders), /fixture-secret|fixture message|owner/);
  assert.deepEqual(ownerNameRpc.output.parse(await invoke(ownerNameRpc.name, { id: bot })).owner, {
    id: 'owner', name: '李同事',
  });
  denyOwnerName = true;
  assert.equal(ownerNameRpc.output.parse(await invoke(ownerNameRpc.name, { id: bot })).owner, undefined);
  assert.equal(resolve.mock.callCount(), 0);
  assert.equal(run.mock.callCount(), 0);
  assert.deepEqual(replies, ['pair']);
});
