import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client, Events } from 'discord.js';
import { startTwoBots } from './two-bots.ts';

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
        options: { body: { content: string; message_reference: { message_id: string } } },
      ) => {
        const { content, message_reference } = options.body;
        if (content.startsWith('agent-'))
          answers.push([token, path, message_reference.message_id, content].join(' '));
        return { id: 'response' };
      },
    );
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
