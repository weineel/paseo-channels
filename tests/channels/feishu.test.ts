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
      create_time: '1760000000123',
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
  assert.equal(incoming.sentAt, 1760000000123);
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

test('Feishu uses only a valid nested message creation time', () => {
  const event = {
    create_time: '1760000000999',
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: {
      message_type: 'text',
      message_id: 'om_1',
      chat_type: 'p2p',
      chat_id: 'oc_dm',
      content: JSON.stringify({ text: 'hello' }),
    },
  };
  for (const create_time of [undefined, '', '0', '-1', '1.1', '0x123', '9007199254740992']) {
    assert.equal(
      feishuMessage({ ...event, message: { ...event.message, create_time } }, 'ou_bot')?.sentAt,
      undefined,
    );
  }
});

test('群内 @ 的富文本保留图文顺序，文件私聊与直接引用可进入同一请求', () => {
  const sender = { sender_type: 'user', sender_id: { open_id: 'ou_user' } };
  const message = {
    message_type: 'post', message_id: 'om_post', chat_type: 'group', chat_id: 'oc_group',
    parent_id: 'om_parent', root_id: 'om_root',
    mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '助手' }],
    content: JSON.stringify({ title: '对比', content: [
      [{ tag: 'at', user_id: '@_user_1' }, { tag: 'text', text: '之前' }],
      [{ tag: 'img', image_key: 'img_a' }],
      [{ tag: 'text', text: '之后' }, { tag: 'img', image_key: 'img_b' }],
    ] }),
  };
  assert.equal(feishuMessage({ sender, message }, 'other'), null);
  const post = feishuMessage({ sender, message }, 'ou_bot');
  assert.equal(post?.text, '对比\n之前\n[图片1]\n之后[图片2]');
  assert.deepEqual(post?.attachments?.map(a => a.key), ['img_a', 'img_b']);
  assert.equal(post?.parentId, 'om_parent');
  const file = feishuMessage({ sender, message: { ...message, chat_type: 'p2p',
    message_type: 'file', content: '{"file_name":"预算.xlsx","file_key":"file_1"}' } }, 'ou_bot');
  assert.deepEqual(file?.attachments, [{ type: 'file', key: 'file_1', name: '预算.xlsx' }]);
});

test('群内 @ 加单图不作为空 @ 丢弃，话题回复不隐式引用首帖', () => {
  const incoming = feishuMessage({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: {
      message_id: 'om_image', message_type: 'image', content: '{"image_key":"img_a"}',
      chat_id: 'oc_group', chat_type: 'group', thread_id: 'omt_t', parent_id: 'om_root', root_id: 'om_root',
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '助手' }],
    },
  }, 'ou_bot')!;
  assert.equal(incoming.parentId, undefined);
  verifyGroupRouting('feishu', { appId: 'fake', appSecret: 'fake' }, incoming);
});

test('同一张图片在富文本中重复出现时沿用首次序号，纯图不虚构用户文字', () => {
  const message = (content: unknown[]) => feishuMessage({
    sender: { sender_type: 'user', sender_id: { open_id: 'user' } },
    message: { message_type: 'post', message_id: 'om', chat_type: 'p2p', chat_id: 'oc',
      content: JSON.stringify({ content: [content] }) },
  }, 'bot')!;
  const first = { tag: 'img', image_key: 'img_1' };
  const post = message([{ tag: 'text', text: '对比' }, first, { tag: 'img', image_key: 'img_2' }, first]);
  assert.equal(post.text, '对比[图片1][图片2][图片1]');
  assert.equal(post.attachments?.length, 2);
  assert.equal(message([first]).text, '');
  assert.equal(message([{ tag: 'text', text: '[图片1]' }, first]).text, '[图片1][图片1]');
});
