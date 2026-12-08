import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Bridge } from '../server/bridge.ts';
import { Store } from '../server/store.ts';
import type { Incoming, Transport, ChannelAdapter } from '../shared/channel.ts';
test('共享 agent 按序执行，其他 agent 可并行，结果各回原消息', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-dispatch-'));
  const db = new Store(dir);
  const started: string[] = [],
    replies: string[] = [];
  const gates = new Map<string, () => void>();
  const adapter: ChannelAdapter = {
    create: (_credentials, _receive, status) =>
      ({
        async start() {
          status('online');
        },
        async stop() {},
        async reply(m, text) {
          replies.push(m.id + '=' + text);
        },
      }) satisfies Transport,
  };
  const host = {
    async resolve(route: any) {
      return { workspaceId: 'w', agentId: route.agentId };
    },
    async run(_agent: string, _key: string, text: string) {
      started.push(text);
      await new Promise<void>((resolve) => gates.set(text, resolve));
      return { text: 'reply ' + text };
    },
  };
  const app = new Bridge(db, host, {
    feishu: adapter,
    discord: adapter,
    telegram: adapter,
    dingtalk: adapter,
  });
  t.after(async () => {
    for (const fn of gates.values()) fn();
    await app.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const [id, agentId] of [
    ['a', 'same'],
    ['b', 'same'],
    ['c', 'different'],
  ]) {
    db.save(
      {
        id,
        name: id,
        channel: 'feishu',
        enabled: true,
        groups: [],
        dmOverrides: [],
        route: { kind: 'agent', agentId, share: true },
      },
      { appId: id, appSecret: 's' },
    );
    db.accept(id, {
      id: 'pair',
      chatId: id,
      senderId: id,
      kind: 'dm',
      mentioned: false,
      text: db.pair(id).code,
    });
    const m: Incoming = { id, kind: 'dm', chatId: id, senderId: id, text: id, mentioned: false };
    db.accept(id, m);
    db.accept(id, m);
  }
  await app.start();
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 15));
    assert.ok(f());
  };
  await until(() => started.includes('c'));
  assert.deepEqual(started, ['a', 'c']);
  gates.get('a')!();
  gates.get('c')!();
  await until(() => started.includes('b'));
  gates.get('b')!();
  await until(() => db.pending().length === 0);
  assert.deepEqual(replies.filter((x) => x.includes('=reply')).sort(), [
    'a=reply a',
    'b=reply b',
    'c=reply c',
  ]);
});

test('首条请求的工作区解析暂时失败时，同会话的第二条不能先执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-resolve-order-'));
  const store = new Store(dir);
  let calls = 0;
  const ran: string[] = [];
  const adapter: ChannelAdapter = {
    create: (_c, _r, status) => ({
      async start() {
        status('online');
      },
      async stop() {},
      async reply() {},
    }),
  };
  const bridge = new Bridge(
    store,
    {
      async resolve() {
        if (++calls === 1) throw new Error('temporary');
        return { agentId: 'one', workspaceId: 'w' };
      },
      async run(_id, _key, text) {
        ran.push(text);
        return { text: 'ok' };
      },
    },
    { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.save(
    {
      id: 'bot',
      name: 'bot',
      channel: 'feishu',
      enabled: true,
      groups: [],
      dmOverrides: [],
      route: { kind: 'workspace', workspaceId: 'w', launch: { kind: 'profile', profileId: 'p' } },
    },
    { appId: 'app', appSecret: 'fake' },
  );
  const dm: Incoming = {
    id: 'first',
    kind: 'dm',
    senderId: 'me',
    chatId: 'me',
    text: 'one',
    mentioned: false,
  };
  store.accept('bot', { ...dm, text: store.pair('bot').code });
  store.accept('bot', dm);
  store.accept('bot', { ...dm, id: 'second', text: 'two' });
  await bridge.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ran, []);
});
