import { bots, startTwoBots } from './two-bots.ts';
import { verifyGroupRouting } from './group-route.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dingtalkAdapter } from '../../server/channels/dingtalk.ts';
import type { Incoming } from '../../shared/channel.ts';

class StreamSocket extends EventTarget {
  sent: object[] = [];
  send(frame: string) {
    this.sent.push(JSON.parse(frame));
  }
  close() {
    this.dispatchEvent(new Event('close'));
  }
  push(topic: string, id: string, data: object) {
    this.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({
          type: 'CALLBACK',
          headers: { topic, messageId: id },
          data: JSON.stringify(data),
        }),
      }),
    );
  }
}

test('钉钉只在已有群时为当前机器人读取头像，签名下载地址不进入界面', async (t) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yWioAAAAASUVORK5CYII=';
  const requests: string[] = [];
  let icon: string | null = 'https://static.dingtalk.com/media/fixture.png?signature=fixture-signature';
  const transport = dingtalkAdapter(async (url, init) => {
    const target = new URL(String(url));
    requests.push(target.href);
    const headers = new Headers(init?.headers);
    if (target.pathname.endsWith('/accessToken')) return Response.json({ accessToken: 'fixture-token', expireIn: 3600 });
    if (target.pathname.endsWith('/getBotListInGroup')) {
      assert.equal(headers.get('x-acs-dingtalk-access-token'), 'fixture-token');
      assert.deepEqual(JSON.parse(String(init?.body)), { openConversationId: 'group' });
      return Response.json({ chatbotInstanceVOList: [
        { robotCode: 'other-robot', downloadIconURL: 'https://static.dingtalk.com/media/wrong.png' },
        { robotCode: 'current-robot', downloadIconURL: icon },
      ] });
    }
    assert.equal(target.href, icon);
    assert.equal(headers.has('x-acs-dingtalk-access-token'), false);
    assert.equal(init?.redirect, 'error');
    return new Response(new Uint8Array(Buffer.from(png, 'base64')), { headers: { 'content-type': 'image/png' } });
  }).create({ clientId: 'fixture-client', clientSecret: 'fixture-secret' }, async () => {}, () => {});
  t.after(() => transport.stop());

  assert.equal(await transport.avatar!(), undefined);
  assert.equal(requests.length, 0);
  const ownGroup = { chatId: 'group', robotCode: 'current-robot' };
  assert.equal(await transport.avatar!(ownGroup), 'data:image/png;base64,' + png);
  assert.equal(requests.length, 3);
  assert.equal(await transport.avatar!({ chatId: 'group' }), undefined);
  icon = 'https://static.dingtalk.com.example.invalid/media/fixture.png';
  assert.equal(await transport.avatar!(ownGroup), undefined);
  assert.equal(requests.length, 5);
  icon = null;
  assert.equal(await transport.avatar!(ownGroup), null);
});

test('钉钉用已发布模板投放群聊和私聊进度，按实例更新三个变量并验证投放结果', async (t) => {
  const sends: { path: string; method: string; body: Record<string, unknown> }[] = [];
  let refuseDelivery = false;
  let tooLarge = false;
  const transport = dingtalkAdapter(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body));
    sends.push({ path, body, method: init!.method! });
    if (path.endsWith('/accessToken')) return Response.json({ accessToken: 'test', expireIn: 7200 });
    assert.equal(new Headers(init!.headers).get('x-acs-dingtalk-access-token'), 'test');
    if (path.endsWith('/createAndDeliver')) {
      return Response.json({ success: true, result: {
        outTrackId: body.outTrackId, deliverResults: [{ success: !refuseDelivery }],
      } });
    }
    return tooLarge ? new Response(null, { status: 413 }) : Response.json({ success: true, result: true });
  }).create({ clientId: 'A', clientSecret: 'test' }, async () => {}, () => {});
  t.after(() => transport.stop());
  const view = { title: '执行中', details: 'read · 执行中' };
  const msg: Incoming = {
    kind: 'group', chatId: 'origin', id: 'message', senderId: 'staff', mentioned: true, text: '查资料',
    replyData: { robotCode: 'robot', staffId: 'staff' },
  };
  assert.equal(await transport.startProgress!(msg, view), undefined);
  assert.equal(sends.length, 0);
  const group = await transport.startProgress!(msg, view, 'card-template');
  assert.equal(group?.chatId, 'origin');
  assert.equal(group?.parentId, 'message');
  const create = sends.at(-1)!;
  assert.equal(group!.messageId, create.body.outTrackId);
  assert.equal(create.body.cardTemplateId, 'card-template');
  assert.equal(create.path, '/v1.0/card/instances/createAndDeliver');
  assert.equal(create.method, 'POST');
  assert.equal(create.body.openSpaceId, 'dtv1.card//IM_GROUP.origin');
  assert.deepEqual(create.body.imGroupOpenDeliverModel, { robotCode: 'robot' });
  assert.deepEqual(create.body.cardData, { cardParamMap: { ...view, answer: '' } });
  const final = { title: '已完成', details: 'read · 已完成', answer: '最终答复' };
  assert.equal(await transport.updateProgress!(msg, group!, final), true);
  assert.deepEqual(sends.at(-1), {
    method: 'PUT', path: '/v1.0/card/instances', body: {
      outTrackId: group!.messageId,
      cardData: { cardParamMap: final },
      cardUpdateOptions: { updateCardDataByKey: true },
    },
  });
  tooLarge = true;
  assert.equal(await transport.updateProgress!(msg, group!, final), false);
  await transport.startProgress!({ ...msg, kind: 'dm', chatId: 'personal' }, view, 'card-template');
  assert.equal(sends.at(-1)!.body.openSpaceId, 'dtv1.card//IM_ROBOT.staff');
  assert.deepEqual(sends.at(-1)!.body.imRobotOpenDeliverModel, { spaceType: 'IM_ROBOT' });
  assert.notEqual(sends.at(-1)!.body.outTrackId, group!.messageId);
  refuseDelivery = true;
  await assert.rejects(transport.startProgress!(msg, view, 'unpublished'), /未确认进度卡片送达/);
});

test('DingTalk Stream admits the targeted robot callback, ACKs after admission, and uses robot REST when webhook expired', async () => {
  const events: Incoming[] = [];
  const socket = new StreamSocket();
  const calls: { path: string; data: Record<string, unknown> }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const data = JSON.parse(String(init?.body));
    calls.push({ path, data });
    if (path.endsWith('/open'))
      return Response.json({ endpoint: 'wss://example.invalid/socket', ticket: 'test' });
    if (path.endsWith('accessToken')) return Response.json({ accessToken: 'test', expireIn: 7200 });
    return Response.json({ processQueryKey: 'ref' });
  };
  const transport = dingtalkAdapter(fetcher, () => socket).create(
    { clientId: 'robot_A', clientSecret: 'test' },
    async (msg) => {
      events.push(msg);
    },
    () => {},
  );
  await transport.start();
  socket.dispatchEvent(new Event('open'));
  const frame = {
    msgId: 'real_msg_id',
    msgtype: 'text',
    text: { content: ' hi ' },
    conversationType: '2',
    conversationId: 'group',
    conversationTitle: 'Group',
    senderStaffId: 'member',
    robotCode: 'robot_A',
    chatbotUserId: 'botDingId',
    atUsers: [{ dingtalkId: 'botDingId' }],
    sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=fixture',
    sessionWebhookExpiredTime: 1,
  };
  const topic = '/v1.0/im/bot/messages/get';
  socket.push(topic, 'callback-1', frame);
  socket.push(topic, 'callback-2', { ...frame, atUsers: [{ dingtalkId: 'other' }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1);
  verifyGroupRouting('dingtalk', { clientId: 'test', clientSecret: 'fake' }, events[0]);
  assert.equal(events[0].id, 'real_msg_id');
  assert.equal(events[0].text, 'hi');
  assert.ok(socket.sent.some((value) => JSON.stringify(value).includes('callback-1')));
  await transport.reply(events[0], 'ready');
  const sent = calls.at(-1)!;
  assert.equal(sent.path, '/v1.0/robot/groupMessages/send');
  assert.equal(sent.data.openConversationId, 'group');
  assert.equal(sent.data.robotCode, 'robot_A');
  assert.equal(sent.data.msgParam, '{"content":"ready"}');
  await transport.stop();
});

test('DingTalk replies through the official session webhook, then falls back to robot REST for unknown URLs', async () => {
  const calls: { url: string; body: object; headers: Headers }[] = [];
  const transport = dingtalkAdapter(async (address, options) => {
    const url = String(address);
    calls.push({ url, body: JSON.parse(String(options?.body)), headers: new Headers(options?.headers) });
    if (url.endsWith('/accessToken')) return Response.json({ accessToken: 'test', expireIn: 7200 });
    if (url.endsWith('/groupMessages/send')) return Response.json({ processQueryKey: 'sent' });
    return Response.json({ errcode: 0 });
  }).create(
    { clientId: 'test', clientSecret: 'fixture' },
    async () => {},
    () => {},
  );
  const official = 'https://oapi.dingtalk.com/robot/sendBySession?session=fixture';
  const target = { webhook: official, expires: String(Date.now() + 3600000), robotCode: 'test' };
  const msg: Incoming = {
    kind: 'group',
    chatId: 'group',
    senderId: 'user',
    id: 'msg',
    mentioned: true,
    text: 'question',
    replyData: target,
  };
  await transport.reply(msg, 'result');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.dingtalk.com/v1.0/oauth2/accessToken');
  assert.equal(calls[1].url, official);
  assert.deepEqual(calls[1].body, { msgtype: 'text', text: { content: 'result' } });
  assert.equal(calls[1].headers.get('x-acs-dingtalk-access-token'), 'test');

  for (const webhook of [
    'https://unknown.invalid/robot/sendBySession?session=fixture',
    'https://oapi.dingtalk.com/robot/send?access_token=other',
    'malformed',
  ]) {
    const first = calls.length;
    await transport.reply({ ...msg, replyData: { ...target, webhook } }, 'again');
    assert.ok(
      calls.slice(first).every((call) => new URL(call.url).origin === 'https://api.dingtalk.com'),
    );
    assert.equal(calls.at(-1)?.url, 'https://api.dingtalk.com/v1.0/robot/groupMessages/send');
  }
  const last = calls.length;
  await assert.rejects(
    transport.reply({ ...msg, kind: 'dm', replyData: { ...target, webhook: 'bad' } }, 'no target'),
  );
  assert.equal(calls.length, last);
  await transport.stop();
});

test('DingTalk admits private messages after reconnect and replies only to their original sender', async (t) => {
  const sockets: StreamSocket[] = [];
  const states: string[] = [],
    events: Incoming[] = [];
  const sent: { path: string; data: Record<string, unknown> }[] = [];
  const adapter = dingtalkAdapter(
    async (input, init) => {
      const path = new URL(String(input)).pathname;
      sent.push({ path, data: JSON.parse(String(init?.body)) });
      if (path.endsWith('/open'))
        return Response.json({ endpoint: 'wss://gateway.invalid', ticket: 'test' });
      if (path.endsWith('/accessToken')) return Response.json({ accessToken: 'token', expireIn: 7200 });
      return Response.json({ processQueryKey: 'ok' });
    },
    () => {
      const ws = new StreamSocket();
      sockets.push(ws);
      return ws;
    },
  );
  const transport = adapter.create(
    { clientId: 'receiver', clientSecret: 'fixture' },
    async (msg) => {
      events.push(msg);
    },
    (state) => states.push(state),
  );
  t.after(() => transport.stop());
  await transport.start();
  sockets[0].dispatchEvent(new Event('open'));
  sockets[0].close();
  for (let i = 0; i < 100 && sockets.length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sockets.length, 2);
  const frame = {
    msgId: 'private-1',
    msgtype: 'text',
    text: { content: 'hello' },
    conversationType: '1',
    conversationId: 'private-chat',
    senderStaffId: 'the-user',
    senderNick: 'User',
    robotCode: 'receiver',
  };
  sockets[0].push('/v1.0/im/bot/messages/get', 'stale', frame);
  sockets[1].dispatchEvent(new Event('open'));
  sockets[1].push('/v1.0/im/bot/messages/get', 'current', frame);
  assert.deepEqual(states, ['connecting', 'online', 'connecting', 'online']);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'dm');
  assert.equal(events[0].mentioned, false);
  await transport.reply(events[0], 'answer');
  assert.deepEqual(sent.at(-1), {
    path: '/v1.0/robot/oToMessages/batchSend',
    data: {
      robotCode: 'receiver',
      msgKey: 'sampleText',
      msgParam: '{"content":"answer"}',
      userIds: ['the-user'],
    },
  });
});

test('DingTalk isolates two Stream robots in one group through admission, replay, binding and reply', async (t) => {
  const sockets = new Map<string, StreamSocket>();
  const answers: string[] = [];
  const adapter = dingtalkAdapter(
    async (address, init) => {
      const url = new URL(String(address));
      const body = JSON.parse(String(init?.body));
      if (url.pathname.endsWith('/open'))
        return Response.json({ endpoint: 'wss://gateway.invalid', ticket: body.clientId });
      if (url.pathname.endsWith('/accessToken'))
        return Response.json({ accessToken: body.appKey, expireIn: 7200 });
      assert.equal(url.pathname, '/robot/sendBySession');
      if (body.text.content.startsWith('agent-')) {
        answers.push(
          [
            new Headers(init?.headers).get('x-acs-dingtalk-access-token'),
            url.searchParams.get('session'),
            body.text.content,
          ].join(' '),
        );
      }
      return Response.json({ errcode: 0 });
    },
    (address) => {
      const socket = new StreamSocket();
      sockets.set(new URL(address).searchParams.get('ticket')!, socket);
      return socket;
    },
  );
  const group = await startTwoBots(
    t,
    'dingtalk',
    adapter,
    {
      A: { clientId: 'ding-A', clientSecret: 'fixture-A' },
      B: { clientId: 'ding-B', clientSecret: 'fixture-B' },
    },
    'group',
    'member',
  );
  await t.waitFor(() => assert.equal(sockets.size, 2));
  for (const bot of bots) {
    const socket = sockets.get('ding-' + bot)!;
    socket.dispatchEvent(new Event('open'));
    // The app-scoped callback identifies the receiving bot, even in the same group.
    for (const [msgId, targets] of [
      ['first', ['A']],
      ['second', ['B']],
      ['both', ['A', 'B']],
    ] as const) {
      const frame = {
        conversationType: '2',
        conversationId: 'group',
        senderStaffId: 'member',
        msgId,
        msgtype: 'text',
        chatbotUserId: 'user-' + bot,
        robotCode: 'robot-' + bot,
        text: { content: msgId },
        atUsers: targets.map((id) => ({ dingtalkId: 'user-' + id })),
        isInAtList: targets.some((id) => id === bot),
        sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=' + bot + '-' + msgId,
        sessionWebhookExpiredTime: Date.now() + 3600000,
      };
      socket.push('/v1.0/im/bot/messages/get', msgId + '-delivery', frame);
      socket.push('/v1.0/im/bot/messages/get', msgId + '-retry', frame);
    }
  }
  await group.verify();
  assert.deepEqual(answers.sort(), [
    'ding-A A-both agent-A/both',
    'ding-A A-first agent-A/first',
    'ding-B B-both agent-B/both',
    'ding-B B-second agent-B/second',
  ]);
});

test('钉钉 Stream 只接收获准触发的图文、单图和文件，用下载码换取临时地址', async t => {
  const socket = new StreamSocket();
  const messages: Incoming[] = [];
  const url = 'https://down.dingtalk.com/media/report?signature=private';
  let exchanged = 0;
  const transport = dingtalkAdapter(async (target, init) => {
    const path = new URL(String(target)).pathname;
    if (path.endsWith('/open')) return Response.json({ endpoint: 'wss://example.invalid', ticket: 'ticket' });
    if (path.endsWith('accessToken')) return Response.json({ accessToken: 'secret', expireIn: 3600 });
    const token = new Headers(init?.headers).get('x-acs-dingtalk-access-token');
    if (path === '/v1.0/robot/messageFiles/download') {
      assert.equal(token, 'secret');
      assert.deepEqual(JSON.parse(String(init?.body)), { robotCode: 'bot', downloadCode: 'doc' });
      return Response.json({ downloadUrl: exchanged++ ? 'https://127.0.0.1/' : url });
    }
    assert.equal(target, url);
    assert.equal(token, null);
    return new Response('report');
  }, () => socket).create({ clientId: 'bot', clientSecret: 'fixture' },
    async message => { messages.push(message); }, () => {});
  t.after(() => transport.stop());
  await transport.start();
  const topic = '/v1.0/im/bot/messages/get';
  const group = { conversationId: 'g', conversationType: '2', senderStaffId: 'u' };
  const post = { ...group, msgId: 'a', msgtype: 'richText', content: { richText: [
    { text: '比较' }, { type: 'picture', downloadCode: 'a' }, { text: '和' }, { type: 'picture', downloadCode: 'b' },
  ] } };
  socket.push(topic, '1', post);
  socket.push(topic, '2', { ...post, isInAtList: true });
  socket.push(topic, '3', { ...group, msgId: 'b', msgtype: 'picture', conversationType: '1', content: { downloadCode: 'pic' } });
  socket.push(topic, '4', { ...group, msgId: 'c', msgtype: 'file', isInAtList: true, content: { downloadCode: 'doc', fileName: 'log.txt' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages.map(m => m.text), ['比较[图片1]和[图片2]', '', '']);
  assert.deepEqual(messages.flatMap(m => m.attachments?.map(f => f.key)), ['a', 'b', 'pic', 'doc']);
  assert.equal(exchanged, 0);
  const file = messages[2].attachments![0];
  assert.equal((await transport.downloadAttachment!('c', file)).fileName, 'log.txt');
  await assert.rejects(transport.downloadAttachment!('c', file), /下载地址无效/);
});
