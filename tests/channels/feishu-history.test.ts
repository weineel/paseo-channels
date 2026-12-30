import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { Incoming } from '../../shared/channel.ts';

interface Request {
  method: string;
  url: string;
  params?: Record<string, string | number>;
}

const messagesUrl = '/open-apis/im/v1/messages';

async function startTransport(t: TestContext, request: (request: Request) => unknown) {
  const home = mkdtempSync(join(tmpdir(), 'paseo-feishu-history-'));
  t.mock.property(process, 'env', { ...process.env, PASEO_HOME: home });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sdk: typeof import('@larksuiteoapi/node-sdk') = createRequire(import.meta.url)(
    '@larksuiteoapi/node-sdk',
  );
  t.mock.method(sdk.WSClient.prototype, 'start', async () => {});
  t.mock.method(sdk.WSClient.prototype, 'close', () => {});
  t.mock.method(sdk.Client.prototype, 'request', async (options: Request) =>
    options.url.endsWith('/bot/v3/info') ? { code: 0, bot: { open_id: 'ou_bot' } } : request(options),
  );
  const { feishu, feishuMessage } = await import('../../server/channels/feishu.ts');
  const transport = feishu.create({ appId: 'fixture', appSecret: 'fixture' }, async () => {}, () => {});
  await transport.start();
  t.after(() => transport.stop());
  return { transport, feishuMessage };
}

function historyItem(id: string, milliseconds: number, extra: Record<string, unknown> = {}) {
  return {
    message_id: id,
    thread_id: 'omt_topic',
    root_id: 'om_root',
    create_time: String(milliseconds),
    chat_id: 'oc_group',
    msg_type: 'text',
    sender: { id: 'ou_member', sender_type: 'user' },
    body: { content: JSON.stringify({ text: id }) },
    ...extra,
  };
}

test('飞书话题预览使用话题容器，补查首帖并按时间附上请求前最近十条回复', async (t) => {
  const requests: Request[] = [];
  const { transport, feishuMessage } = await startTransport(t, (request) => {
    requests.push(request);
    if (request.url === `${messagesUrl}/om_root`) {
      return { code: 0, data: { items: [historyItem('om_root', 1000, { root_id: undefined })] } };
    }
    assert.equal(request.url, messagesUrl);
    return { code: 0, data: { items: [
      historyItem('om_future', 4000),
      historyItem('om_trigger', 3000),
      historyItem('om_other_topic', 2999, { thread_id: 'omt_other' }),
      historyItem('om_other_group', 2998, { chat_id: 'oc_other' }),
      ...Array.from({ length: 12 }, (_, n) => historyItem('om_reply_' + (12 - n), 2100 - n)),
      historyItem('om_reply_12', 2100),
    ], has_more: false } };
  });
  const trigger = feishuMessage({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_requester' } },
    message: {
      message_id: 'om_trigger', message_type: 'text', chat_type: 'group', chat_id: 'oc_group',
      thread_id: 'omt_topic', root_id: 'om_root', create_time: '3000',
      content: JSON.stringify({ text: '@_user_1 请继续' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '机器人' }],
    },
  }, 'ou_bot');
  assert.ok(trigger && transport.readHistory);
  const history = await transport.readHistory(trigger, { preview: true });
  assert.deepEqual(history.messages.map(({ id }) => id), [
    'om_root', 'om_reply_3', 'om_reply_4', 'om_reply_5', 'om_reply_6', 'om_reply_7', 'om_reply_8',
    'om_reply_9', 'om_reply_10', 'om_reply_11', 'om_reply_12',
  ]);
  const list = requests.find(({ url }) => url === messagesUrl);
  assert.equal(list?.method, 'GET');
  assert.equal(list?.params?.container_id_type, 'thread');
  assert.equal(list?.params?.container_id, 'omt_topic');
  assert.equal(list?.params?.sort_type, 'ByCreateTimeDesc');
  assert.equal(list?.params?.end_time, undefined);
  assert.equal(requests.filter(({ url }) => url === `${messagesUrl}/om_root`).length, 1);
});

test('飞书私聊历史按原 chat 查询，隐藏配对码并保留可解析的发送者名称', async (t) => {
  const requests: Request[] = [];
  const privateItem = (id: string, time: number, extra: Record<string, unknown> = {}) =>
    historyItem(id, time, { chat_id: 'oc_private', thread_id: undefined, root_id: undefined, ...extra });
  const { transport } = await startTransport(t, (request) => {
    requests.push(request);
    if (request.url.startsWith('/open-apis/contact/')) return { code: 0, data: { user: { name: '同事甲' } } };
    return { code: 0, data: { items: [
      privateItem('later_same_millisecond', 3100),
      privateItem('trigger', 3100),
      privateItem('earlier_same_millisecond', 3100),
      privateItem('pairing', 2900, { body: { content: '{"text":"PC-0123456789ABCDEFAB"}' } }),
      privateItem('private_image', 2800, { msg_type: 'image', body: { content: '{"image_key":"unused"}' } }),
      privateItem('foreign_private', 2700, { chat_id: 'oc_other_private' }),
      privateItem('recalled', 2600, { deleted: true }),
    ], has_more: true, page_token: 'opaque-next-page' } };
  });
  assert.ok(transport.readHistory);
  const result = await transport.readHistory({
    id: 'trigger', senderId: 'ou_member', chatId: 'oc_private', kind: 'dm', mentioned: false,
    text: '请问刚才聊了什么', sentAt: 3100,
  });
  assert.equal(result.status, 'ok');
  assert.ok(result.nextPageToken);
  assert.deepEqual(result.messages, [
    { id: 'private_image', text: '[图片]', createdAt: 2800, sender: '同事甲' },
    { id: 'earlier_same_millisecond', text: 'earlier_same_millisecond', createdAt: 3100, sender: '同事甲' },
  ]);
  assert.equal(requests[0]?.params?.container_id_type, 'chat');
  assert.equal(requests[0]?.params?.container_id, 'oc_private');
  assert.equal(requests[0]?.params?.page_token, undefined);
  assert.equal(requests.filter(({ url }) => url.startsWith('/open-apis/contact/')).length, 1);
});

test('飞书历史续页保留跨页的同毫秒位置，前页没有可用记录时仍返回续页令牌', async (t) => {
  const { transport } = await startTransport(t, (request) => {
    if (request.url.startsWith('/open-apis/contact/')) return { code: 99991672 };
    assert.equal(request.params?.page_size, 20);
    if (request.params?.page_token === 'older-page') {
      return { code: 0, data: { items: [historyItem('om_01', 3100), historyItem('om_00', 3000)] } };
    }
    assert.equal(request.params?.page_token, undefined);
    return { code: 0, data: {
      items: [historyItem('om_03', 3100), historyItem('om_02', 3100)], has_more: true, page_token: 'older-page',
    } };
  });
  assert.ok(transport.readHistory);
  const trigger: Incoming = {
    id: 'om_02', senderId: 'ou_member', chatId: 'oc_group', threadId: 'omt_topic',
    rootId: 'om_root', kind: 'group', mentioned: true, text: '请继续', sentAt: 3100,
  };
  const first = await transport.readHistory(trigger);
  assert.ok(first.nextPageToken);
  assert.deepEqual(first.messages, []);
  const next = await transport.readHistory(trigger, { pageToken: first.nextPageToken });
  assert.deepEqual(next.messages.map(({ id }) => id), ['om_00', 'om_01']);
  assert.equal(first.status, 'partial');
  assert.equal(next.status, 'ok');
});

test('飞书群主线读取话题首帖和富文本，范围排除其他话题的回复', async (t) => {
  const { transport } = await startTransport(t, (request) => {
    if (request.url.startsWith('/open-apis/contact/')) return { code: 99991672 };
    assert.deepEqual(request.params, {
      container_id_type: 'chat', container_id: 'oc_group', sort_type: 'ByCreateTimeDesc',
      page_size: 20, end_time: '4',
    });
    return { code: 0, data: { items: [
      historyItem('outside_first', 3200, { thread_id: undefined }),
      historyItem('thread_reply', 3000),
      historyItem('om_root', 2800, { root_id: undefined }),
      historyItem('group_rich_text', 2500, {
        thread_id: undefined, root_id: 'ordinary_reply_root', msg_type: 'post',
        mentions: [{ key: '@_user_1', name: '成员甲' }],
        body: { content: JSON.stringify({ zh_cn: { title: '周报', content: [[
          { tag: 'at', user_id: '@_user_1', user_name: '' }, { tag: 'text', text: '跟进发布' },
          { tag: 'img', image_key: 'secret-resource' },
        ]] } }) },
      }),
    ] } };
  });
  assert.ok(transport.readHistory);
  const result = await transport.readHistory({
    id: 'trigger', senderId: 'ou_member', chatId: 'oc_group', kind: 'group', mentioned: true,
    text: '主线里有什么？', sentAt: 3100,
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.messages.map(({ id, text, sender }) => [id, text, sender]), [
    ['group_rich_text', '周报\n@成员甲跟进发布[图片]', 'ou_member'],
    ['om_root', 'om_root', 'ou_member'],
  ]);
});

test('飞书历史区分无记录、权限不足、网络异常与只取得部分话题', async (t) => {
  const trigger: Incoming = {
    id: 'trigger', senderId: 'ou_member', chatId: 'oc_group', kind: 'group', mentioned: true,
    text: '话题聊了什么？', sentAt: 3100, threadId: 'omt_topic', rootId: 'om_root',
  };
  let response: unknown = { code: 0, data: { items: [] } };
  const { transport } = await startTransport(t, (request) => {
    if (request.url === `${messagesUrl}/om_root`) return { code: 230050 };
    if (request.url.startsWith('/open-apis/contact/')) return { code: 99991672 };
    if (response instanceof Error) throw response;
    return response;
  });
  assert.ok(transport.readHistory);
  const empty = await transport.readHistory(trigger);
  assert.equal(empty.status, 'ok');
  assert.deepEqual(empty.messages, []);
  response = { code: 99991672, msg: '敏感的 SDK 返回内容' };
  assert.deepEqual(await transport.readHistory(trigger), { messages: [], status: 'permission' });
  response = new Error('network');
  assert.deepEqual(await transport.readHistory(trigger), { messages: [], status: 'unavailable' });
  response = { code: 0, data: { items: [historyItem('visible_reply', 2000)] } };
  const partial = await transport.readHistory(trigger, { preview: true });
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.messages.map(({ id }) => id), ['visible_reply']);
});

test('直接引用只能读取同一会话内未撤回原消息的文件', async t => {
  const source: Incoming = { kind: 'group', id: 'om_now', senderId: 'ou_a', chatId: 'oc_group',
    mentioned: true, text: '总结', parentId: 'om_doc', sentAt: 2000 };
  let extra: Record<string, unknown> = {};
  const { transport } = await startTransport(t, request => {
    assert.equal(request.url, messagesUrl + '/om_doc');
    return { code: 0, data: { items: [historyItem('om_doc', 1000, {
      thread_id: undefined, root_id: undefined, msg_type: 'file',
      body: { content: '{"file_key":"file_doc","file_name":"报告.pdf"}' }, ...extra,
    })] } };
  });
  assert.deepEqual(await transport.readAttachments!(source, 'om_doc'), [
    { type: 'file', key: 'file_doc', name: '报告.pdf' },
  ]);
  for (extra of [{ chat_id: 'other' }, { deleted: true }, { thread_id: 'other', parent_id: 'om_x' }]) {
    await assert.rejects(transport.readAttachments!(source, 'om_doc'));
  }
});

test('飞书下载使用对应的消息和资源，按实际字节限流，拒绝保密消息', async t => {
  const { Readable } = await import('node:stream');
  let size = 20 * 1024 * 1024;
  let received: Request | undefined;
  const { transport } = await startTransport(t, request => {
    received = request;
    const data = size ? Buffer.alloc(size) : Buffer.from('{"code":234038}');
    return Object.assign(Readable.from([data]), { statusCode: size ? 200 : 400, headers: {} });
  });
  const file = { type: 'file' as const, key: 'file_1', name: '../报告.pdf' };
  const content = await transport.downloadAttachment!('om_doc', file);
  assert.equal(content.bytes.length, size);
  assert.equal(content.fileName, '报告.pdf');
  assert.equal(received?.url, messagesUrl + '/om_doc/resources/file_1');
  assert.deepEqual(received?.params, { type: 'file' });
  size++;
  await assert.rejects(transport.downloadAttachment!('om_doc', file), /20 MiB/);
  size = 0;
  await assert.rejects(transport.downloadAttachment!('om_doc', file), /保密/);
});

test('从话题首帖补查附件索引，普通跟帖不读取文件内容', async t => {
  const requests: string[] = [];
  const { transport } = await startTransport(t, request => {
    requests.push(request.url);
    return { code: 0, data: { items: request.url === messagesUrl ? [] : [
      historyItem('om_root', 1000, { root_id: undefined, sender: { id: 'member' }, msg_type: 'post',
        body: { content: '{"content":[[{"tag":"img","image_key":"secret-image"}]]}' } }),
    ] } };
  });
  const preview = await transport.readHistory!({ id: 'om_trigger', chatId: 'oc_group', threadId: 'omt_topic',
    kind: 'group', text: '你好', senderId: 'ou_a', mentioned: true, rootId: 'om_root', sentAt: 3000 }, { preview: true });
  assert.deepEqual(preview.root, { id: 'om_root', attachments: [{ type: 'image', key: 'secret-image' }] });
  assert.doesNotMatch(JSON.stringify(preview.messages), /secret-image/);
  assert.deepEqual(requests, [messagesUrl, messagesUrl + '/om_root']);
});

test('SDK 解压后仅返回流时仍按 HTTP 状态识别图片', async t => {
  const { Readable } = await import('node:stream');
  const { transport } = await startTransport(t, (request: Request & { validateStatus?: (code: number) => boolean }) => {
    request.validateStatus?.(200);
    return Readable.from([Buffer.from('89504e470d0a1a0a', 'hex')]);
  });
  const result = await transport.downloadAttachment!('om_image', { type: 'image', key: 'img_1' });
  assert.equal(result.mimeType, 'image/png');
});
