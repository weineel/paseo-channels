import { startTwoBots } from './two-bots.ts';
import { verifyGroupRouting } from './group-route.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { telegramAdapter } from '../../server/channels/telegram.ts';
import type { Incoming } from '../../shared/channel.ts';

test('Telegram 在原话题显示输入状态和可折叠的进度，原位更新后可重试最终答复', async (t) => {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let unchanged = false;
  const adapter = telegramAdapter(async (url, init) => {
    const method = String(url).split('/').at(-1)!;
    calls.push({ method, body: JSON.parse(String(init?.body)) });
    if (unchanged)
      return Response.json(
        {
          ok: false,
          description: 'Bad Request: message is not modified: specified new message content is the same',
        },
        { status: 400 },
      );
    return Response.json({ ok: true, result: method === 'sendChatAction' ? true : { message_id: 21 } });
  });
  const transport = adapter.create(
    { token: 'fixture' },
    async () => {},
    () => {},
  );
  t.after(() => transport.stop());
  const msg: Incoming = {
    kind: 'group',
    chatId: '-100',
    threadId: '7',
    id: '-100:19',
    replyData: { messageId: '19' },
    senderId: 'u',
    text: 'question',
    mentioned: true,
  };
  await transport.typing!(msg);
  assert.deepEqual(calls[0], {
    method: 'sendChatAction',
    body: { chat_id: '-100', message_thread_id: 7, action: 'typing' },
  });
  const view = { title: '执行中', details: '读取 · 运行中' };
  const receipt = await transport.startProgress!(msg, view);
  assert.deepEqual(receipt, { messageId: '21', chatId: '-100', threadId: '7' });
  const panel = {
    type: 'details',
    summary: '执行中',
    blocks: [{ type: 'paragraph', text: view.details }],
  };
  assert.deepEqual(calls[1], {
    method: 'sendRichMessage',
    body: {
      chat_id: '-100',
      message_thread_id: 7,
      reply_parameters: { message_id: 19, allow_sending_without_reply: false },
      rich_message: { blocks: [panel] },
    },
  });
  const final = { title: '已完成', details: '读取 · 已完成', answer: '<b>raw</b>\n完成' };
  assert.equal(await transport.updateProgress!(msg, receipt!, final), true);
  assert.deepEqual(calls[2], {
    method: 'editMessageText',
    body: {
      chat_id: '-100',
      message_id: 21,
      rich_message: {
        blocks: [
          { type: 'paragraph', text: final.answer },
          { type: 'details', summary: final.title, blocks: [{ type: 'paragraph', text: final.details }] },
        ],
      },
    },
  });
  unchanged = true;
  assert.equal(await transport.updateProgress!(msg, receipt!, final), true);
  assert.equal(
    await transport.updateProgress!(msg, receipt!, { ...final, answer: '🙂'.repeat(32768) }),
    false,
  );
  assert.equal(calls.length, 4);
});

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

test('Telegram exposes a bounded image for the connected bot without exposing its authenticated file URL', async (t) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yWioAAAAASUVORK5CYII=';
  const image = Buffer.from(png, 'base64');
  const downloads: string[] = [];
  let filePath = 'photos/file_1.png';
  let hasPhoto = true;
  let downloadBody: Uint8Array<ArrayBuffer> = new Uint8Array(image);
  const transport = telegramAdapter(async (url, init) => {
    const request = new URL(String(url));
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (request.pathname.startsWith('/file/')) {
      downloads.push(request.href);
      assert.equal(init?.redirect, 'error');
      return new Response(downloadBody, { headers: { 'content-type': 'image/png' } });
    }
    switch (request.pathname.split('/').at(-1)) {
      case 'getMe': return ok({ id: 68, username: 'identity' });
      case 'getUpdates': return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
      case 'getUserProfilePhotos':
        assert.deepEqual(JSON.parse(String(init?.body)), { user_id: 68, limit: 1 });
        return ok(hasPhoto ? { total_count: 1, photos: [[{ file_id: 'small', width: 160, height: 160 }]] }
          : { total_count: 0, photos: [] });
      case 'getFile':
        assert.deepEqual(JSON.parse(String(init?.body)), { file_id: 'small' });
        return ok({ file_path: filePath });
      default: return assert.fail('Unexpected Telegram method');
    }
  }).create({ token: 'fixture-token' }, async () => {}, () => {});
  t.after(() => transport.stop());

  assert.equal(await transport.avatar!(), undefined);
  await transport.start();
  assert.equal(await transport.avatar!(), 'data:image/png;base64,' + png);
  assert.deepEqual(downloads, ['https://api.telegram.org/file/botfixture-token/photos/file_1.png']);
  downloadBody = new Uint8Array(256 * 1024 + 1);
  downloadBody.set(image);
  assert.equal(await transport.avatar!(), undefined);
  downloadBody = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(await transport.avatar!(), undefined);
  filePath = 'https://example.invalid/unsafe.png';
  assert.equal(await transport.avatar!(), undefined);
  assert.equal(downloads.length, 3);
  hasPhoto = false;
  assert.equal(await transport.avatar!(), null);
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
  const targets = new Map<string, { threadId: number; source: number }>();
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
    if (method === 'sendChatAction') return ok(true);
    if (method === 'sendRichMessage') {
      assert.equal(body.chat_id, '-100');
      const source = body.reply_parameters.message_id;
      const progressId = 100 + source;
      targets.set(token + '/' + progressId, { threadId: body.message_thread_id, source });
      return ok({ message_id: progressId });
    }
    if (method === 'editMessageText') {
      assert.equal(body.chat_id, '-100');
      const target = targets.get(token + '/' + body.message_id);
      assert.ok(target);
      const block = body.rich_message.blocks[0];
      if (block.type === 'paragraph')
        answers.push([token, target.threadId, target.source, block.text].join(' '));
      return ok({ message_id: body.message_id });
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

const forum = { from: { id: 8 }, chat: { id: -90, type: 'supergroup' }, message_thread_id: 6 };
const caption = { caption: '@my_bot 分析', caption_entities: [{ type: 'mention', offset: 0, length: 7 }] };

async function pollFiles(batches: object[][], download?: typeof fetch) {
  const messages: Incoming[] = [];
  let confirm!: () => void;
  const done = new Promise<void>(resolve => { confirm = resolve; });
  const last = batches.at(-1)!.length;
  const transport = telegramAdapter(async (url, init) => {
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (String(url).endsWith('getMe')) return ok({ id: 1, username: 'my_bot' });
    if (!String(url).endsWith('getUpdates')) return download!(url, init);
    const { offset } = JSON.parse(String(init?.body));
    if (offset === last + 1) confirm();
    if (offset === 0 && batches.length)
      return ok(batches.shift()!.map((message, i) => ({ update_id: i + 1, message })));
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Error('stopped'))));
  }).create({ token: 'private' }, async message => { messages.push(message); }, () => {});
  await transport.start();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([done, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('未确认全部更新')), 3000);
    })]);
  } catch (error) {
    await transport.stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return { messages, transport };
}

test('Telegram 论坛从说明中识别 @，选取最大照片，私聊文档下载时校验路径', async t => {
  const photo = [{ file_id: 'large', width: 800, height: 600 }, { file_id: 'small', width: 80, height: 60 }];
  const { messages, transport } = await pollFiles([[
    { ...forum, message_id: 1, photo },
    { ...forum, message_id: 2, photo, ...caption },
    { from: { id: 8 }, chat: { id: 8, type: 'private' }, message_id: 3,
      document: { file_id: 'report', file_name: 'report.txt' } },
  ]], async (url, init) => {
    if (String(url).endsWith('getFile')) {
      const { file_id } = JSON.parse(String(init?.body));
      return Response.json({ ok: true, result: { file_path: file_id === 'report' ? 'documents/file.txt' : '../unsafe' } });
    }
    assert.equal(url, 'https://api.telegram.org/file/botprivate/documents/file.txt');
    return new Response('text');
  });
  t.after(() => transport.stop());
  assert.deepEqual(messages.map(m => [m.text, m.attachments?.[0].key]), [['分析', 'large'], ['', 'report']]);
  const [picture, doc] = messages;
  assert.equal(picture.threadId, '6');
  assert.equal((await transport.downloadAttachment!(doc.id, doc.attachments![0])).fileName, 'report.txt');
  await assert.rejects(transport.downloadAttachment!(picture.id, picture.attachments![0]), /下载地址无效/);
});

test('Telegram 跨轮询相册在确认前合并，只有同一发送者同一话题的照片共用 @', async t => {
  const part = (id: number) => ({ ...forum, message_id: id, media_group_id: 'album',
    photo: [{ file_id: 'img' + id, width: 320, height: 240 }] });
  const first = { ...part(1), ...caption };
  const { messages, transport } = await pollFiles([[first], [
    first, { ...part(2), from: { id: 9 } }, { ...part(3), message_thread_id: 7 },
    part(4), { ...part(5), chat: { id: -91, type: 'group' } },
    { ...forum, message_id: 6, text: '@my_bot 独立', entities: caption.caption_entities },
  ]]);
  t.after(() => transport.stop());
  assert.deepEqual(messages.map(m => [m.id, m.text]), [['-90:1', '分析'], ['-90:6', '独立']]);
  assert.deepEqual(messages[0].attachments?.map(f => f.key), ['img1', 'img4']);
  assert.equal(messages[0].replyData?.messageId, '1');
});
