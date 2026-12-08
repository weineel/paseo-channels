import { verifyGroupRouting } from './group-route.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { discordMessage, discordReply } from '../../server/channels/discord.ts';

const frame = {
  id: 'msg-1',
  channel_id: 'thread-channel',
  guild_id: 'guild',
  author: { id: 'member', username: 'Alice' },
  mentions: [{ id: '417' }],
  content: '<@!417> <@9> any news?',
};
test('Discord consumes targeted guild mentions and replies in the originating channel without pinging other members', () => {
  assert.equal(discordMessage(frame, '556'), null);
  assert.equal(discordMessage({ ...frame, webhook_id: 'webhook' }, '417'), null);
  const incoming = discordMessage(frame, '417')!;
  assert.equal(incoming.chatId, 'thread-channel');
  verifyGroupRouting('discord', { token: 'fake' }, incoming);
  assert.equal(incoming.text, '<@9> any news?');
  assert.equal(incoming.senderId, 'member');
  const result = discordReply(incoming, 'status @everyone', 'send-1', 0);
  assert.match(result.nonce, /^[a-f0-9]{24}$/);
  assert.deepEqual(result, {
    nonce: result.nonce,
    enforce_nonce: true,
    content: 'status @everyone',
    message_reference: { message_id: 'msg-1', fail_if_not_exists: true },
    allowed_mentions: { parse: [], replied_user: false },
  });
  assert.equal(
    discordMessage({ ...frame, mentions: [], guild_id: undefined, content: 'pair-me' }, '417')?.kind,
    'dm',
  );
});

test('Discord resolves a stable bot id from /users/@me with a bot authorization header', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://discord.com/api/v10/users/@me');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bot fixture');
    return Response.json({ bot: true, id: '417', username: 'Name can change' });
  });
  const { discord } = await import('../../server/channels/discord.ts');
  assert.equal(await discord.identify!({ token: 'fixture' }), '417');
});
