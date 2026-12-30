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

test('Discord 群内 @ 或私聊可带多附件，去掉 @ 后无文字也可接收', async t => {
  const url = 'https://cdn.discordapp.com/attachments/42/53/image.png?ex=ffffffff&hm=secret';
  const data = { ...frame, channel_id: '42', id: '14', content: '<@417>', attachments: [
    { id: '53', url, filename: 'image.png', content_type: 'image/png' },
    { id: '54', url: 'https://cdn.discordapp.com/attachments/42/54/file', filename: '../log.txt' },
  ] };
  assert.equal(discordMessage({ ...data, mentions: [] }, '417'), null);
  assert.equal(discordMessage({ ...data, attachments: [] }, '417'), null);
  const incoming = discordMessage(data, '417')!;
  assert.equal(incoming.text, '');
  verifyGroupRouting('discord', { token: 'fixture' }, incoming);
  assert.equal(discordMessage({ ...data, guild_id: undefined, content: '' }, '417')?.attachments?.length, 2);
  const { discord } = await import('../../server/channels/discord.ts');
  const transport = discord.create({ token: 'token' }, async () => {}, () => {});
  t.after(() => transport.stop());
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    seen.push(String(target));
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).has('authorization'), false);
    return new Response(target === url ? Buffer.from('89504e470d0a1a0a', 'hex') : 'hello');
  });
  const [image, file] = incoming.attachments!;
  const missingType = discordMessage({ ...data, attachments: [{ ...data.attachments[0], content_type: undefined }] }, '417')!;
  assert.equal(missingType.attachments![0].type, 'image');
  assert.equal((await transport.downloadAttachment!(incoming.id, image)).mimeType, 'image/png');
  assert.equal((await transport.downloadAttachment!(incoming.id, file)).fileName, 'log.txt');
  const unsafe = discordMessage({ ...data, attachments: [{...data.attachments[0], url: 'https://localhost/secret'}] }, '417')!;
  await assert.rejects(transport.downloadAttachment!(unsafe.id, unsafe.attachments![0]));
  assert.deepEqual(seen, [url, data.attachments[1].url]);
});

test('Discord 排队到签名失效时只刷新原消息的同一附件', async t => {
  const { discord } = await import('../../server/channels/discord.ts');
  const transport = discord.create({ token: 'token' }, async () => {}, () => {});
  t.after(() => transport.stop());
  const base = 'https://cdn.discordapp.com/attachments/42/53/log.txt';
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    seen.push(url);
    if (url === base + '?ex=ffffffff') return new Response('report');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bot token');
    return Response.json({ attachments: [{ id: '52', url: base }, { id: '53', url: base + '?ex=ffffffff' }] });
  });
  const file = await transport.downloadAttachment!('14', { key: '53', url: base + '?ex=1', type: 'file' });
  assert.equal(file.bytes.toString(), 'report');
  assert.deepEqual(seen, ['https://discord.com/api/v10/channels/42/messages/14', base + '?ex=ffffffff']);
});

test('附件下载按流的实际大小中止，错误中不显示签名地址', async t => {
  const { discord } = await import('../../server/channels/discord.ts');
  const transport = discord.create({ token: 'token' }, async () => {}, () => {});
  t.after(() => transport.stop());
  const file = { key: '2', type: 'file' as const, url: 'https://cdn.discordapp.com/attachments/1/2/file?hm=secret' };
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => {
    if (cancelled) throw new Error(file.url);
    return new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(new Uint8Array(20 * 1024 * 1024));
        stream.enqueue(new Uint8Array(1));
      },
      cancel() { cancelled = true; },
    }));
  });
  await assert.rejects(transport.downloadAttachment!('7', file), /20 MiB/);
  assert.ok(cancelled);
  await assert.rejects(transport.downloadAttachment!('7', file), error => !String(error).includes('secret'));
});
