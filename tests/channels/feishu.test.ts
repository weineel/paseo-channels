import { verifyGroupRouting } from './group-route.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { feishuMessage, feishuReply } from '../../server/channels/feishu.ts';

test('two Feishu bots in the same thread only accept their own mention and reply to the incoming message', () => {
  const event = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: {
      message_type: 'text',
      message_id: 'om_1',
      chat_type: 'group',
      chat_id: 'oc_group',
      thread_id: 'omt_topic',
      content: JSON.stringify({ text: '@_user_1 status?' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_A' }, name: '助手' }],
    },
  };
  assert.equal(feishuMessage(event, 'ou_bot_B'), null);
  const incoming = feishuMessage(event, 'ou_bot_A')!;
  assert.equal(incoming.text, 'status?');
  verifyGroupRouting('feishu', { appId: 'fake', appSecret: 'fake' }, incoming);
  assert.equal(incoming.kind, 'group');
  assert.equal(incoming.threadId, 'omt_topic');
  assert.equal(incoming.senderId, 'ou_user');
  const first = feishuReply(incoming, 'done', 'delivery1', 0);
  assert.equal(first.data.uuid, feishuReply(incoming, 'done', 'delivery1', 0).data.uuid);
  assert.notEqual(first.data.uuid, feishuReply(incoming, 'done', 'delivery1', 1).data.uuid);
  assert.match(first.data.uuid, /^[a-f0-9]{24}$/);
  assert.deepEqual(first, {
    path: { message_id: 'om_1' },
    data: { msg_type: 'text', content: '{"text":"done"}', reply_in_thread: true, uuid: first.data.uuid },
  });
  assert.equal(
    feishuMessage(
      { ...event, sender: { sender_type: 'app', sender_id: { open_id: 'ou_x' } } },
      'ou_bot_A',
    ),
    null,
  );
});
