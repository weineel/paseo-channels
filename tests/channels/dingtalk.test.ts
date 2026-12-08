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
    sessionWebhook: 'https://oapi.dingtalk.com/robot/send?sessionToken=fixture',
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

test('DingTalk rejects a reply webhook outside the official endpoint without issuing a request', async () => {
  let calls = 0;
  const transport = dingtalkAdapter(async () => {
    calls++;
    return Response.json({ errcode: 0 });
  }).create(
    { clientId: 'test', clientSecret: 'secret' },
    async () => {},
    () => {},
  );
  const msg: Incoming = {
    kind: 'group',
    chatId: 'g',
    senderId: 'u',
    id: 'm',
    mentioned: true,
    text: 'hi',
    replyData: { webhook: 'https://example.invalid/robot/send', expires: String(Date.now() + 3600000) },
  };
  await assert.rejects(transport.reply(msg, 'result'), {
    message: '钉钉回复失败，请检查机器人消息权限和会话状态',
  });
  assert.equal(calls, 0);
  await transport.stop();
});
