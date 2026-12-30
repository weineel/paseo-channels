import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Bridge } from '../server/bridge.ts';
import type { RunOptions } from '../server/paseo.ts';
import { Store } from '../server/store.ts';
import type { Channel, AttachmentContent, MessageAttachment, HistoryQuery, Incoming } from '../shared/channel.ts';

async function setup(
  t: TestContext,
  run: (bridge: Bridge, key: string, text: string, options?: RunOptions) => Promise<void>,
  enabled = true,
  sizes: Record<string, number> = {},
  onDownload?: (store: Store) => void,
  channel: Channel = 'feishu',
) {
  const dir = await mkdtemp(join(tmpdir(), 'paseo-channel-history-'));
  const store = new Store(dir);
  const reads: Array<{ chatId: string; threadId?: string; query?: HistoryQuery }> = [];
  const replies: string[] = [];
  const failures: unknown[] = [];
  const downloads: string[] = [];
  const uploads: string[] = [];
  const runs: string[] = [];
  const resolved: string[] = [];
  let accept!: (message: Incoming) => Promise<void>;
  const rootFiles: MessageAttachment[] = [{ type: 'file', key: 'om_root_key', name: '预算.xlsx' }];
  const adapter = {
    create(_credentials: unknown, receive: typeof accept, status: (value: 'online') => void) {
      accept = receive;
      return {
        async start() { status('online'); },
        async stop() {},
        async reply(_message: Incoming, text: string) { replies.push(text); },
        async readAttachments(_message: Incoming, id: string): Promise<MessageAttachment[]> {
          if (id === 'om_root') return rootFiles;
          return [{ type: 'file', key: id + '_key', name: '预算.xlsx' }];
        },
        async downloadAttachment(id: string, file: MessageAttachment) {
          onDownload?.(store);
          downloads.push(id + '/' + file.key);
          if (file.key === 'failed') throw new Error('private-resource-key');
          return { bytes: Buffer.alloc(sizes[file.key] ?? 4), fileName: file.name ?? 'image.png',
            mimeType: file.type === 'image' ? 'image/png' : 'application/octet-stream' };
        },
        async readHistory(message: Incoming, query?: HistoryQuery) {
          reads.push({ chatId: message.chatId, threadId: message.threadId, query });
          return {
            status: 'ok' as const,
            ...(message.rootId && { root: { id: message.rootId, attachments: rootFiles } }),
            messages: [{ id: 'om_before', text: query?.pageToken ? '更早的内容' : '先前的标记历史', createdAt: 10 }],
            nextPageToken: query?.pageToken ? undefined : 'feishu-page-2',
          };
        },
      };
    },
  };
  const bridge = new Bridge(store, {
    async uploadAttachment({ bytes, fileName, mimeType }: AttachmentContent) {
      uploads.push(fileName);
      return { type: 'uploaded_file' as const, fileName, mimeType, size: bytes.length,
        id: 'u' + uploads.length, path: '/fixture/' + fileName };
    },
    async resolve(_route, title) {
      resolved.push(title);
      return { workspaceId: 'workspace', agentId: 'agent' };
    },
    async run(_agent, key, text, _recovering, options) {
      try {
        runs.push(text);
        options?.beforeSubmit?.();
        await run(bridge, key, text, options);
      } catch (error) {
        failures.push(error);
      }
      return { text: '答复' };
    },
  }, { feishu: adapter, dingtalk: adapter, discord: adapter, telegram: adapter });
  t.after(async () => {
    await bridge.stop();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  store.save({
    id: 'bot', channel, name: '机器人', enabled: true,
    groups: [{ chatId: 'group', members: [], separateThreads: false }], dmOverrides: [],
    route: { kind: 'workspace', workspaceId: 'workspace', launch: { kind: 'profile', profileId: 'profile' } },
    progressEnabled: false, receiveAttachments: enabled,
  }, channel === 'feishu' ? { appId: 'cli_fixture', appSecret: 'fixture' }
    : channel === 'dingtalk' ? { clientId: 'robot', clientSecret: 'secret' } : { token: 'fixture' });
  store.accept('bot', {
    id: 'pair', kind: 'dm', chatId: 'private', senderId: 'owner', mentioned: false, text: store.pair('bot').code,
  });
  await bridge.start();
  return {
    rootFiles, store, reads, downloads, uploads, runs, replies, resolved,
    accept,
    async delivered() {
      for (let i = 0; i < 100 && !replies.length; i++) await delay(30);
      assert.ok(replies.length);
      if (failures.length) throw failures[0];
    },
  };
}

const request = { id: 'om_request', senderId: 'owner', text: '请继续', sentAt: 20 };

test('话题在派发前带原话题历史，Paseo 用户正文保持为原请求', async (t) => {
  const app = await setup(t, async (_bridge, key, text, options) => {
    assert.equal(text, '请继续');
    assert.match(options?.historyContext ?? '', /先前的标记历史/);
    assert.ok(options?.historyContext?.includes(key));
  });
  app.accept({ ...request, kind: 'group', chatId: 'group', threadId: 'omt_current', mentioned: true });
  await app.delivered();
  assert.deepEqual(app.reads, [{ chatId: 'group', threadId: 'omt_current', query: { preview: true } }]);
});

test('私聊仅在原回合按需读取，续页令牌限于本轮已读取的页面', async (t) => {
  const app = await setup(t, async (bridge, key, _text, options) => {
    assert.ok(options?.historyContext?.includes(key));
    assert.equal(app.reads.length, 0);
    const outside = await bridge.readFeishuHistory('agent', key, async () => false);
    assert.equal(outside.status, 'outside_turn');
    let observations = 0;
    const changed = await bridge.readFeishuHistory('agent', key, async () => ++observations === 1);
    assert.deepEqual(changed, { status: 'outside_turn', messages: [] });
    const check = async () => true;
    const first = await bridge.readFeishuHistory('agent', key, check);
    assert.equal(first.messages[0]?.text, '先前的标记历史');
    assert.ok(first.nextPageToken);
    const invalid = await bridge.readFeishuHistory('agent', key, check, 'feishu-page-from-another-chat');
    assert.equal(invalid.status, 'invalid_page');
    const next = await bridge.readFeishuHistory('agent', key, check, first.nextPageToken);
    assert.equal(next.messages[0]?.text, '更早的内容');
  });
  app.accept({ ...request, kind: 'dm', chatId: 'private', mentioned: false });
  await app.delivered();
  assert.deepEqual(app.reads, [
    { chatId: 'private', threadId: undefined, query: { pageToken: undefined } },
    { chatId: 'private', threadId: undefined, query: { pageToken: undefined } },
    { chatId: 'private', threadId: undefined, query: { pageToken: 'feishu-page-2' } },
  ]);
});

const image = { type: 'image' as const, key: 'img_1' };
const dm: Incoming = { ...request, kind: 'dm', chatId: 'private', mentioned: false };

test('其他渠道只向获准的回合传递随消息附件，不带入飞书历史', async t => {
  for (const channel of ['discord', 'dingtalk', 'telegram'] as const) {
    const app = await setup(t, async (_bridge, _key, text, options) => {
      assert.equal(text, '请继续');
      assert.deepEqual(options?.files?.map(f => f.role), ['image', undefined]);
    }, true, {}, undefined, channel);
    const message = { ...dm, attachments: [image, { type: 'file' as const, key: 'log', name: 'log.txt' }] };
    await app.accept({ ...message, senderId: 'other', id: 'denied' });
    await app.accept(message);
    await app.delivered();
    assert.deepEqual(app.uploads, ['image.png', 'log.txt']);
    assert.deepEqual(app.runs, ['请继续']);
    assert.deepEqual(app.reads, []);

    app.store.save({ ...app.store.list()[0], receiveAttachments: false });
    app.replies.length = 0;
    await app.accept({ ...message, id: 'disabled', text: '' });
    await app.delivered();
    assert.deepEqual(app.downloads, ['om_request/img_1', 'om_request/log']);
    assert.match(app.replies[0], /未启用/);
    assert.deepEqual(app.runs, ['请继续']);
  }
});

test('本条图片与直接引用文件同轮派发且保留视觉角色', async t => {
  const app = await setup(t, async (_bridge, _key, text, options) => {
    assert.equal(text, '请继续');
    assert.deepEqual(options?.files?.map(f => [f.fileName, f.role]), [['image.png', 'image'], ['预算.xlsx', undefined]]);
  });
  app.accept({ ...dm, attachments: [image], parentId: 'om_doc' });
  await app.delivered();
  assert.deepEqual(app.downloads, ['om_request/img_1', 'om_doc/om_doc_key']);
  assert.deepEqual(app.runs, ['请继续']);
});

test('关闭附件时不下载，纯附件不派发，图文保留独立文字并告知用户', async t => {
  for (const text of ['', '请继续']) {
    const app = await setup(t, async () => {}, false);
    await app.accept({ ...dm, text, attachments: [image] });
    await app.delivered();
    assert.deepEqual(app.downloads, []);
    assert.deepEqual(app.runs, text ? [text] : []);
    if (!text) assert.deepEqual(app.resolved, []);
    assert.match(app.replies.at(-1)!, /未启用/);
  }
});

test('本轮 10 个、50 MiB 可提交，超出数量或总字节不上传，重复资源只计一次', async t => {
  const files = Array.from({ length: 11 }, (_, i) => ({ ...image, key: 'img_' + i }));
  const mb = 1024 * 1024;
  for (const [count, extra, expected] of [[10, 0, 10], [11, 0, 0], [10, 1, 0]]) {
    const app = await setup(t, async () => {}, true, { img_0: 20*mb, img_1: 20*mb, img_2: 10*mb - 28 + extra });
    await app.accept({ ...dm, attachments: [...files.slice(0, count), files[0]] });
    await app.delivered();
    assert.equal(app.uploads.length, expected);
    if (!expected) assert.match(app.replies[0], /拆分/);
  }
});

test('两图缺一时标明序号并阻止依赖缺图的操作，下载错误不泄漏资源', async t => {
  const app = await setup(t, async (_bridge, _key, _text, options) => {
    assert.match(options?.historyContext ?? '', /附件1.*失败/);
    assert.match(options?.historyContext ?? '', /不要.*缺失/);
    assert.equal(options?.files?.length, 1);
  });
  await app.accept({ ...dm, text: '对比[图片1][图片2]', attachments: [{ ...image, key: 'failed' }, image] });
  await app.delivered();
  assert.match(app.replies[0], /附件1.*失败/);
  assert.doesNotMatch(app.replies[0], /private-resource-key/);
});

test('纯图片进入原聊天，提示接续已有任务或询问用途，全部失败则不派发', async t => {
  const app = await setup(t, async () => {});
  await app.accept({ ...dm, text: '', attachments: [image] });
  await app.delivered();
  assert.match(app.runs[0], /前文.*询问/);
  const failed = await setup(t, async () => {});
  await failed.accept({ ...dm, text: '', attachments: [{ ...image, key: 'failed' }] });
  await failed.delivered();
  assert.deepEqual(failed.runs, []);
  assert.match(failed.replies[0], /失败/);
});

test('首帖附件仅在所属回合按序号取用，不泄露资源 key，重复调用复用同一份上传', async t => {
  const app = await setup(t, async (bridge, key, _text, options) => {
    assert.match(options!.historyContext!, /预算.xlsx/);
    assert.doesNotMatch(options!.historyContext!, /om_root_key/);
    assert.deepEqual(app.downloads, []);
    const read = (current: boolean, indexes = [1]) =>
      bridge.readRootAttachments('agent', key, async () => current, indexes);
    await assert.rejects(read(false), /回合/);
    await assert.rejects(read(true, [2]), /序号/);
    assert.deepEqual(app.downloads, []);
    const first = await read(true);
    assert.match(first, /fixture.*预算.xlsx/);
    assert.doesNotMatch(first, /om_root_key/);
    assert.equal(await read(true), first);
  });
  await app.accept({ ...request, kind: 'group', chatId: 'group', threadId: 'omt_current',
    rootId: 'om_root', mentioned: true });
  await app.delivered();
  assert.deepEqual(app.downloads, ['om_root/om_root_key']);
  assert.deepEqual(app.uploads, ['预算.xlsx']);
});

test('首帖工具拒绝自选消息 ID，并在活动回合中合并随消息和首帖额度', async t => {
  const { feishuRootAttachmentTool } = await import('../server/history-tool.ts');
  const app = await setup(t, async (bridge, key, text) => {
    const tool = feishuRootAttachmentTool(bridge);
    const timeline = { refetch: async () => ({
      entries: [{ turnId: 'turn', item: { type: 'user_message', clientMessageId: key, text } }],
      agent: { activeTurn: { turnId: 'turn' } }, hasOlder: false,
    }) };
    const context = { agent: { id: 'agent' }, paseo: { agents: { ref: () => ({ timeline }) } },
      signal: AbortSignal.timeout(3000) } as never;
    const input = { requestKey: key, indexes: [1] };
    assert.equal((await tool.execute({ ...input, messageId: 'other' }, context)).isError, true);
    assert.match((await tool.execute(input, context)).text ?? '', /拆分/);
  });
  await app.accept({ ...request, kind: 'group', chatId: 'group', threadId: 'omt_current',
    rootId: 'om_root', mentioned: true, attachments: Array.from({ length: 10 }, (_, i) => ({ ...image, key: 'k' + i })) });
  await app.delivered();
  assert.equal(app.downloads.length, 10);
});

test('解绑后只有真正提交过引用附件的聊天受历史来源限制', async t => {
  for (const enabled of [false, true]) {
    const { store, ...app } = await setup(t, async () => {}, enabled);
    await app.accept({ ...dm, text: '', parentId: 'om_doc' });
    await app.delivered();
    const config = store.list()[0];
    store.save({ ...config, route: { kind: 'agent', agentId: 'agent', share: false } });
    store.accept('bot', { ...dm, id: 'om_new', senderId: 'other', chatId: 'other' });
    const [job] = store.pending();
    const bind = () => store.bind(job, store.binding(job).key, { workspaceId: 'workspace', agentId: 'agent' });
    if (enabled) assert.throws(bind, /历史/);
    else assert.doesNotThrow(bind);
  }
});

test('首帖工具缺少一张图时，对模型和用户都说明缺失项', async t => {
  const app = await setup(t, async (bridge, key) => {
    const result = await bridge.readRootAttachments('agent', key, async () => true, [1, 2]);
    assert.match(result, /不要.*缺失/);
  });
  app.rootFiles.splice(0, 1, image, { ...image, key: 'failed' });
  await app.accept({ ...request, kind: 'group', chatId: 'group', threadId: 'omt_current',
    rootId: 'om_root', mentioned: true });
  await app.delivered();
  assert.match(app.replies[0], /首帖附件2下载失败/);
  assert.doesNotMatch(app.replies[0], /fixture|private-resource-key/);
});

test('下载图文期间关闭接收，停止取件且仍回答独立文字', async t => {
  const app = await setup(t, async () => {}, true, {}, store => {
    store.save({ ...store.list()[0], receiveAttachments: false });
  });
  await app.accept({ ...dm, attachments: [image, { ...image, key: 'second' }] });
  await app.delivered();
  assert.deepEqual(app.runs, ['请继续']);
  assert.equal(app.downloads.length, 1);
  assert.equal(app.uploads.length, 0);
  assert.match(app.replies[0], /未启用/);
});
