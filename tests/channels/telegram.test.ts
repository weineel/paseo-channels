import { startTwoBots } from './two-bots.ts';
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

test('Telegram resumes polling after a network failure, accepts a private message and replies in the same chat', async (t) => {
  let attempts = 0;
  const events: Incoming[] = [],
    states: string[] = [];
  const replies: Record<string, unknown>[] = [];
  let complete!: () => void;
  const done = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const adapter = telegramAdapter(async (url, init) => {
    const method = String(url).split('/').at(-1);
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (method === 'getMe') return ok({ is_bot: true, id: 18, username: 'Test_Bot' });
    const body = JSON.parse(String(init?.body));
    if (method === 'sendMessage') {
      replies.push(body);
      return ok({ message_id: 5 });
    }
    if (++attempts === 1) throw Error('transient');
    if (body.offset === 0)
      return ok([
        {
          update_id: 7,
          message: {
            message_id: 4,
            from: { id: 26, first_name: 'User' },
            chat: { id: 26, type: 'private' },
            text: 'hi',
          },
        },
      ]);
    assert.equal(body.offset, 8);
    complete();
    return new Promise((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(Error('stop')), { once: true }),
    );
  });
  const transport = adapter.create(
    { token: 'fixture' },
    async (msg) => {
      events.push(msg);
    },
    (state) => states.push(state),
  );
  t.after(() => transport.stop());
  await transport.start();
  await done;
  assert.deepEqual(states, ['connecting', 'error', 'online']);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'dm');
  assert.equal(events[0].senderId, '26');
  await transport.reply(events[0], 'answer');
  assert.deepEqual(replies, [
    {
      chat_id: '26',
      text: 'answer',
      reply_parameters: { message_id: 4, allow_sending_without_reply: false },
    },
  ]);
});

test('Telegram isolates two getUpdates streams in one forum and replies with each bot in the original topic', async (t) => {
  const answers: string[] = [];
  const polls = new Map<string, number>();
  const messages = [
    {
      message_id: 11,
      message_thread_id: 7,
      text: '@first_bot first',
      entities: [{ type: 'mention', offset: 0, length: 10 }],
    },
    {
      message_id: 12,
      message_thread_id: 8,
      text: '@other_bot second',
      entities: [{ type: 'mention', offset: 0, length: 10 }],
    },
    {
      message_id: 13,
      message_thread_id: 7,
      text: '@first_bot @other_bot both',
      entities: [
        { type: 'mention', offset: 0, length: 10 },
        { type: 'mention', offset: 11, length: 10 },
      ],
    },
  ].map((msg) => ({ ...msg, chat: { id: -100, type: 'supergroup' }, from: { id: 77 } }));
  const adapter = telegramAdapter(async (address, init) => {
    const [, token, method] = new URL(String(address)).pathname.split('/');
    const body = JSON.parse(String(init?.body));
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (method === 'getMe')
      return ok(
        token === 'botA'
          ? { id: 10, is_bot: true, username: 'first_bot' }
          : { id: 20, is_bot: true, username: 'other_bot' },
      );
    if (method === 'sendMessage') {
      assert.equal(body.chat_id, '-100');
      if (body.text.startsWith('agent-'))
        answers.push([token, body.message_thread_id, body.reply_parameters.message_id, body.text].join(' '));
      return ok({ message_id: 99 });
    }
    assert.equal(method, 'getUpdates');
    if (body.offset === 0) {
      const updates = messages.map((message, i) => ({ update_id: i + 1, message }));
      return ok(updates);
    }
    // Simulate an unconfirmed offset request that never reached the server.
    polls.set(token, (polls.get(token) ?? 0) + 1);
    return new Promise((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(Error('stop')), { once: true }),
    );
  });
  const group = await startTwoBots(
    t,
    'telegram',
    adapter,
    { A: { token: 'A' }, B: { token: 'B' } },
    '-100',
    '77',
  );
  await group.verify();
  await group.restart();
  await t.waitFor(() => assert.deepEqual([...polls.values()], [2, 2]));
  await group.verify();
  assert.deepEqual(answers.sort(), [
    'botA 7 11 agent-A/first',
    'botA 7 13 agent-A/both',
    'botB 7 13 agent-B/both',
    'botB 8 12 agent-B/second',
  ]);
});
