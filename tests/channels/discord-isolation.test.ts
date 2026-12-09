import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client, Events } from 'discord.js';
import { startTwoBots } from './two-bots.ts';
import type { Incoming } from '../../shared/channel.ts';

test('two Discord gateway sessions route mentions and duplicate frames to their own agents and reply references', async (t) => {
  // Load the project's SDK independently of a developer's registered Paseo plugins.
  const home = mkdtempSync(join(tmpdir(), 'channel-discord-home-'));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const { discord } = await import('../../server/channels/discord.ts');
  const sessions = new Map<string, Client>();
  const answers: string[] = [];
  t.mock.method(Client.prototype, 'login', async function (this: Client, token: string) {
    const user = { id: token === 'fixture-A' ? '101' : '202' };
    sessions.set(token, this);
    t.mock.method(
      this.rest,
      'post',
      async (
        path: string,
        options?: { body: { content: string; message_reference: { message_id: string } } },
      ) => {
        if (path.endsWith('/typing')) return;
        const { content, message_reference } = options!.body;
        if (content.startsWith('agent-'))
          answers.push([token, path, message_reference.message_id, content].join(' '));
        return { id: 'response-' + message_reference.message_id };
      },
    );
    t.mock.method(this.rest, 'patch', async (path: string, options: { body: { content: string } }) => {
      const id = path.split('/').at(-1)!;
      const answer = options.body.content.split('\n\n').at(-1)!;
      if (answer.startsWith('agent-'))
        answers.push([token, path.slice(0, path.lastIndexOf('/')), id.slice('response-'.length), answer].join(' '));
      return { id };
    });
    // Login identifies the session before the gateway begins dispatching events.
    this.emit(Events.Raw, { t: 'READY', d: { user } });
    Reflect.apply(this.emit, this, [Events.ClientReady, { user }]);
    return token;
  });
  const group = await startTwoBots(
    t,
    'discord',
    discord,
    { A: { token: 'fixture-A' }, B: { token: 'fixture-B' } },
    'thread-300',
    'member',
  );
  await t.waitFor(() => assert.equal(sessions.size, 2));
  for (const client of sessions.values()) {
    for (const [id, targets, text] of [
      ['11', ['101'], 'first'],
      ['12', ['202'], 'second'],
      ['13', ['101', '202'], 'both'],
    ] as const) {
      const packet = {
        t: 'MESSAGE_CREATE',
        d: {
          id,
          guild_id: 'guild',
          channel_id: 'thread-300',
          author: { id: 'member', username: 'Member' },
          content: targets.map((bot) => '<@' + bot + '>').join(' ') + ' ' + text,
          mentions: targets.map((id) => ({ id })),
        },
      };
      client.emit(Events.Raw, packet);
      client.emit(Events.Raw, packet);
    }
  }
  await group.verify();
  assert.deepEqual(answers.sort(), [
    'fixture-A /channels/thread-300/messages 11 agent-A/first',
    'fixture-A /channels/thread-300/messages 13 agent-A/both',
    'fixture-B /channels/thread-300/messages 12 agent-B/second',
    'fixture-B /channels/thread-300/messages 13 agent-B/both',
  ]);
});

test('Discord 原位更新引用消息并在重新连接后按消息归属私下返回进度', async (t) => {
  const { discord } = await import('../../server/channels/discord.ts');
  const message: Incoming = {
    id: '42', chatId: '100', kind: 'group', senderId: '12', mentioned: true, text: 'question',
  };
  const view = { title: '执行中', details: 'read · 执行中' };
  let gateway: Client;
  let buttonId = '';
  const calls: string[] = [];
  t.mock.method(Client.prototype, 'login', async function (this: Client) {
    gateway = this;
    this.emit(Events.Raw, { t: 'READY', d: { user: { id: '55' } } });
    t.mock.method(this.rest, 'post', async (path: string, options?: { body: {
      content: string; message_reference: { message_id: string };
      components: { components: { custom_id: string; label: string }[] }[];
    } }) => {
      calls.push(path);
      if (!options) return;
      assert.equal(options.body.content, '执行中');
      assert.equal(options.body.message_reference.message_id, '42');
      const button = options.body.components[0].components[0];
      assert.equal(button.label, '查看进度');
      buttonId = button.custom_id;
      return { id: '301' };
    });
    t.mock.method(this.rest, 'patch', async (path: string, options: { body: object }) => {
      calls.push(path);
      assert.deepEqual(options.body, {
        content: '已完成\n\n@everyone 答案',
        allowed_mentions: { parse: [], replied_user: false },
      });
      return { id: '301' };
    });
    return 'fixture';
  });
  const transport = discord.create({ token: 'fixture' }, async () => {}, () => {});
  t.after(() => transport.stop());
  await transport.start();
  await transport.typing!(message);
  const receipt = await transport.startProgress!(message, view);
  assert.deepEqual(receipt, { messageId: '301', chatId: '100', parentId: '42' });
  assert.equal(await transport.updateProgress!(message, receipt!, { ...view, answer: 'x'.repeat(2001) }), false);
  assert.equal(await transport.updateProgress!(message, receipt!, {
    ...view, title: '已完成', answer: '@everyone 答案',
  }), true);
  assert.deepEqual(calls, ['/channels/100/typing', '/channels/100/messages', '/channels/100/messages/301']);
  await transport.stop();

  const restored = discord.create({ token: 'fixture' }, async () => {}, () => {}, undefined,
    (chatId, sourceId, id) => [chatId, sourceId, id].join('/') === '100/42/301' ? 'read · 已完成' : undefined);
  t.after(() => restored.stop());
  await restored.start();
  const replies: object[] = [];
  for (const chatId of ['100', '101']) {
    Reflect.apply(gateway!.emit, gateway!, [Events.InteractionCreate, {
      isButton: () => true, customId: buttonId, channelId: chatId,
      message: { id: '301', author: { id: '55' } },
      reply: async (body: object) => { replies.push(body); },
    }]);
  }
  assert.deepEqual(replies, ['read · 已完成', '此请求的进度记录已不可用。'].map(content => ({
    content, flags: 64, allowedMentions: { parse: [] },
  })));
});
