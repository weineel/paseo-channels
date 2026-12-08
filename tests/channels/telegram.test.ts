import { verifyGroupRouting } from './group-route.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { telegramAdapter } from '../../server/channels/telegram.ts';
import type { Incoming } from '../../shared/channel.ts';

test('Telegram confirms a polled update after admission, routes forum replies and cancels outstanding poll', async () => {
  const calls: { api: string; data: Record<string, unknown> }[] = [];
  const events: Incoming[] = [];
  let resolveFlush!: () => void;
  const flushed = new Promise<void>((resolve) => {
    resolveFlush = resolve;
  });
  const fetcher: typeof fetch = async (url, init) => {
    const api = String(url).split('/').at(-1)!;
    const data = JSON.parse(String(init?.body));
    calls.push({ api, data });
    const result = (value: unknown) => Response.json({ ok: true, result: value });
    if (api === 'getMe') return result({ id: 123, username: 'Helper_Bot' });
    if (api === 'sendMessage') return result({ message_id: 22 });
    if (data.offset === 52) {
      resolveFlush();
      return new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(Error('cancelled')), { once: true }),
      );
    }
    const message = {
      message_id: 14,
      from: { id: 2 },
      chat: { id: -50, type: 'supergroup', title: 'Forum' },
      message_thread_id: 8,
      entities: [{ type: 'mention', offset: 3, length: 11 }],
      text: '🙂 @helper_bot! help',
    };
    return result([
      { update_id: 50, message: { ...message, text: '🙂 @other_bot! help' } },
      { update_id: 51, message },
    ]);
  };
  const transport = telegramAdapter(fetcher).create(
    { token: 'mock' },
    async (event) => {
      events.push(event);
    },
    () => {},
  );
  await transport.start();
  await flushed;
  assert.equal(events.length, 1);
  verifyGroupRouting('telegram', { token: 'fake' }, events[0]);
  assert.equal(events[0].text, '🙂 ! help');
  assert.equal(events[0].chatName, 'Forum');
  await transport.reply(events[0], 'result');
  const sent = calls.find((call) => call.api === 'sendMessage')!.data;
  assert.equal(sent.chat_id, '-50');
  assert.equal(sent.message_thread_id, 8);
  assert.deepEqual(sent.reply_parameters, { message_id: 14, allow_sending_without_reply: false });
  await transport.stop();
});

test('Telegram retries a chunk after explicit rejection without resending previously confirmed parts', async () => {
  const sent: string[] = [];
  let fail = true;
  const fetcher: typeof fetch = async (_, init) => {
    const { text } = JSON.parse(String(init?.body));
    if (fail && text === 'tail') {
      fail = false;
      return Response.json({ ok: false, description: 'secret contents' }, { status: 429 });
    }
    sent.push(text);
    return Response.json({ ok: true, result: {} });
  };
  const transport = telegramAdapter(fetcher).create(
    { token: 'secret-token' },
    async () => {},
    () => {},
  );
  const msg: Incoming = {
    kind: 'dm',
    senderId: 'u',
    chatId: '22',
    id: '22:1',
    text: 'request',
    mentioned: false,
    replyData: { messageId: '1' },
  };
  const first = 'A'.repeat(4096);
  const delivery = {
    sent: 0,
    confirm(count: number) {
      this.sent = count;
    },
  };
  await assert.rejects(transport.reply(msg, first + 'tail', delivery), {
    message: 'Telegram sendMessage 失败',
  });
  assert.equal(delivery.sent, 1);
  await transport.reply(msg, first + 'tail', delivery);
  assert.deepEqual(sent, [first, 'tail']);
  assert.equal(delivery.sent, 2);
  await transport.stop();
});

test('Telegram never includes transport URLs or tokens in setup errors', async () => {
  const phases: string[] = [];
  const transport = telegramAdapter(async (url) => {
    throw new Error('Synthetic failure ' + url);
  }).create(
    { token: 'SYNTHETIC-secret-telegram' },
    async () => {},
    (state) => phases.push(state),
  );
  await assert.rejects(transport.start(), { message: 'Telegram getMe 失败' });
  assert.deepEqual(phases, ['connecting', 'error']);
  await transport.stop();
});

test('Telegram token rotation checks the stable getMe ID before accepting any update', async () => {
  const methods: string[] = [];
  const adapter = telegramAdapter(async (url) => {
    methods.push(String(url).split('/').at(-1)!);
    return Response.json({ ok: true, result: { is_bot: true, id: 68, username: 'renamed_bot' } });
  });
  assert.equal(await adapter.identify!({ token: 'fixture' }), '68');
  const transport = adapter.create(
    { token: 'fixture' },
    async () => assert.fail('Foreign bot traffic'),
    () => {},
    (id) => {
      assert.equal(id, '68');
      throw new Error('Identity mismatch');
    },
  );
  await assert.rejects(transport.start(), /Identity mismatch/);
  assert.deepEqual(methods, ['getMe', 'getMe']);
  await transport.stop();
});
