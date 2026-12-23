import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ReactionRejectedError } from '../../server/errors.ts';
import type { Incoming, ProgressView } from '../../shared/channel.ts';

const msg: Incoming = {
  id: 'om_event',
  chatId: 'oc_chat',
  threadId: 'omt_thread',
  kind: 'group',
  senderId: 'user',
  mentioned: true,
  text: 'hello',
};

const cardReceiptResponse = {
  code: 0,
  data: { message_id: 'om_card', chat_id: 'oc_chat', parent_id: 'om_event', thread_id: 'omt_thread' },
};

async function connectFeishu(t: TestContext, respond: () => unknown) {
  const home = mkdtempSync(join(tmpdir(), 'channel-feishu-reaction-'));
  t.mock.property(process, 'env', { ...process.env, PASEO_HOME: home });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sdk: typeof import('@larksuiteoapi/node-sdk') = createRequire(import.meta.url)(
    '@larksuiteoapi/node-sdk',
  );
  t.mock.method(sdk.WSClient.prototype, 'start', async () => {});
  t.mock.method(sdk.WSClient.prototype, 'close', () => {});
  const sent: { path: string; method?: string; timeout?: number; body: unknown }[] = [];
  const defaults = sdk.defaultHttpInstance.defaults;
  const restoreAdapter = defaults.adapter;
  t.after(() => {
    defaults.adapter = restoreAdapter;
  });
  defaults.adapter = async (config) => {
    const path = new URL(config.url!).pathname;
    let data;
    if (path.includes('/auth/')) data = { code: 0, tenant_access_token: 'fixture', expire: 3600 };
    else if (path.endsWith('/bot/v3/info')) data = { code: 0, bot: { open_id: 'bot' } };
    else {
      sent.push({
        path,
        method: config.method,
        timeout: config.timeout,
        body: config.data && JSON.parse(config.data),
      });
      data = respond();
    }
    return { config, data, status: 200, statusText: 'OK', headers: {} };
  };
  const { feishu } = await import('../../server/channels/feishu.ts');
  const transport = feishu.create(
    { appId: 'reaction-test', appSecret: 'fixture' },
    async () => {},
    () => {},
  );
  await transport.start();
  t.after(() => transport.stop());
  return { transport, sent };
}

const denseAnswer = '完整答复'.repeat(700);
const denseToolCalls = {
  calls: Array.from({ length: 12 }, (_, index) => ({
    title: `网页搜索 · ${index + 1}`,
    status: '已完成',
    sources: Array.from({ length: 8 }, (_, item) => ({
      title: item === 0 ? '[来源] <at id=all>' : `来源 ${item + 1}`,
      url: `https://example.com/group(${index + 1})/result-${item + 1}`,
    })),
  })),
  omitted: 3,
};

test('飞书在原话题回复折叠卡片、原位更新、撤下回执，并遮蔽权限错误中的凭据', async (t) => {
  const warnings: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(...args));
  let result: unknown = { code: 0, data: { reaction_id: 'platform-reaction-id' } };
  let reject = false;
  const { transport, sent } = await connectFeishu(t, () => {
    if (reject)
      throw Object.assign(new Error('sensitive SDK message'), {
        code: 'ERR_BAD_REQUEST',
        response: { status: 403, data: { code: 99991672, msg: 'sensitive response' } },
      });
    return result;
  });
  assert.ok(transport.acknowledge);
  assert.deepEqual(await transport.acknowledge(msg, 'OK'), { reactionId: 'platform-reaction-id' });
  assert.deepEqual(
    [...sent],
    [
      {
        path: '/open-apis/im/v1/messages/om_event/reactions',
        method: 'post',
        timeout: 4000,
        body: { reaction_type: { emoji_type: 'OK' } },
      },
    ],
  );
  assert.deepEqual(warnings, []);

  const revoked = Error('permission revoked');
  await assert.rejects(
    transport.acknowledge(msg, 'THINKING', () => {
      throw revoked;
    }),
    (error) => error === revoked,
  );
  assert.equal(sent.length, 1);

  for (const failure of [{ code: 99991672, msg: 'sensitive response' }, { code: 0, data: {} }, null]) {
    result = failure;
    reject = failure === null;
    await assert.rejects(transport.acknowledge(msg, 'Typing'), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, '飞书表情回应失败，请检查表情权限和原消息状态');
      assert.equal(error instanceof ReactionRejectedError, failure?.code !== 0);
      return true;
    });
  }
  assert.equal(sent.length, 4);
  assert.ok(sent.every((item) => item.path.endsWith('/reactions')));
  assert.deepEqual(warnings, [
    '[paseo-channel] feishu reaction failed (99991672)',
    '[paseo-channel] feishu reaction failed',
    '[paseo-channel] feishu reaction failed (ERR_BAD_REQUEST, 403, 99991672)',
  ]);
  result = cardReceiptResponse;
  reject = false;
  const view = { title: '执行中', details: '已接收 → 执行中' };
  const receipt = await transport.startProgress!(msg, view);
  assert.deepEqual(receipt, {
    messageId: 'om_card',
    chatId: 'oc_chat',
    parentId: 'om_event',
    threadId: 'omt_thread',
  });
  assert.equal(sent[4].path, '/open-apis/im/v1/messages/om_event/reply');
  const reply = sent[4].body as {
    msg_type: string;
    reply_in_thread: boolean;
    content: string;
    uuid: string;
  };
  assert.equal(reply.msg_type, 'interactive');
  assert.equal(reply.reply_in_thread, true);
  const card = JSON.parse(reply.content);
  assert.equal(card.schema, '2.0');
  assert.equal(card.config.update_multi, true);
  assert.deepEqual(card.body.elements, [
    { tag: 'div', text: { tag: 'plain_text', content: '执行中' } },
  ]);
  await transport.startProgress!(msg, view);
  assert.equal((sent[5].body as { uuid: string }).uuid, reply.uuid);

  result = { code: 0 };
  const running = {
    ...view,
    toolCalls: {
      calls: [{ title: '网页搜索 · 飞书折叠面板', status: '执行中' }],
      omitted: 0,
      activeTitle: '网页搜索 · 飞书折叠面板',
    },
  };
  assert.equal(await transport.updateProgress!(msg, receipt!, running), true);
  const active = JSON.parse((sent[6].body as { content: string }).content);
  assert.equal(active.body.elements[0].header.title.content, '执行中');
  assert.equal(active.body.elements[0].elements[0].header.title.content, '调用了 1 次工具');
  assert.equal(active.body.elements[1].text.content, '网页搜索 · 飞书折叠面板');

  const answer = '\n\n  **最终答复**\n\n- 第一项\n- <at id=all></at>\n\n';
  const completed = {
    title: '已完成',
    details: '已接收 → 执行中 → 已完成',
    toolCalls: {
      calls: [
        {
          title: '网页搜索 · 飞书折叠面板',
          status: '已完成',
          sources: [
            { title: '飞书折叠面板开发文档', url: 'https://open.feishu.cn/developers' },
            { title: '标题'.repeat(40), url: 'https://example.com/result?q=exact' },
          ],
        },
        { title: '项目搜索 · progressCard', status: '已完成', detail: '范围：server' },
        { title: '执行命令 · git status', status: '已完成' },
      ],
      omitted: 2,
    },
    answer,
  };
  assert.equal(await transport.updateProgress!(msg, receipt!, completed), true);
  assert.equal(sent[7].method, 'patch');
  assert.equal(sent[7].path, '/open-apis/im/v1/messages/om_card');
  const updated = JSON.parse((sent[7].body as { content: string }).content);
  assert.equal(updated.config.update_multi, true);
  assert.deepEqual(updated.body.elements[1], {
    tag: 'markdown',
    content: '  **最终答复**\n\n- 第一项\n- &lt;at id=all>&lt;/at>',
  });
  assert.equal(updated.body.elements.length, 2);
  const panel = updated.body.elements[0];
  assert.equal(panel.tag, 'collapsible_panel');
  assert.equal(panel.expanded, false);
  assert.equal(panel.header.title.content, '已完成');
  assert.equal(panel.elements.length, 1);
  const tools = panel.elements[0];
  assert.equal(tools.tag, 'collapsible_panel');
  assert.equal(tools.expanded, false);
  assert.equal(tools.header.title.content, '调用了 5 次工具');
  const [omitted, search, inner, command] = tools.elements;
  assert.deepEqual(omitted, {
    tag: 'div',
    text: { tag: 'plain_text', content: '另有 2 个较早的工具调用' },
  });
  assert.deepEqual(command, {
    tag: 'div',
    text: { tag: 'plain_text', content: '执行命令 · git status · 已完成' },
  });
  assert.equal(inner.tag, 'collapsible_panel');
  assert.equal(inner.expanded, false);
  assert.equal(inner.header.title.content, '项目搜索 · progressCard · 已完成');
  assert.deepEqual(inner.elements, [{ tag: 'div', text: { tag: 'plain_text', content: '范围：server' } }]);
  assert.equal(search.tag, 'collapsible_panel');
  assert.equal(search.expanded, false);
  assert.equal(search.header.title.content, '网页搜索 · 飞书折叠面板 · 已完成');
  const sourceRow = search.elements[0];
  assert.equal(sourceRow.tag, 'column_set');
  assert.equal(sourceRow.flex_mode, 'flow');
  const links = sourceRow.columns.map((column: { elements: object[] }) => column.elements[0]);
  assert.equal(links.length, 2);
  assert.equal(links[0].tag, 'button');
  assert.deepEqual(links[0].text, { tag: 'plain_text', content: '飞书折叠面板开发文档' });
  assert.deepEqual(links[0].behaviors, [{ type: 'open_url', default_url: 'https://open.feishu.cn/developers' }]);
  assert.match(links[1].text.content, /…$/u);
  assert.deepEqual(links[1].behaviors, [{ type: 'open_url', default_url: 'https://example.com/result?q=exact' }]);
  assert.equal(
    await transport.updateProgress!(msg, receipt!, { ...completed, answer: '文'.repeat(11000) }),
    false,
  );
  assert.equal(sent.length, 8);

  const dense = {
    ...completed,
    answer: denseAnswer,
    toolCalls: denseToolCalls,
  };
  assert.equal(await transport.updateProgress!(msg, receipt!, dense), true);
  const denseContent = (sent[8].body as { content: string }).content;
  assert.ok(Buffer.byteLength(denseContent) <= 30 * 1024);
  const crowded = JSON.parse(denseContent).body.elements;
  assert.deepEqual(crowded[1], { tag: 'markdown', content: dense.answer });
  const denseTools = crowded[0].elements[0];
  assert.equal(denseTools.header.title.content, '调用了 15 次工具');
  assert.equal(denseTools.elements.length, 13);
  const denseSources = denseTools.elements[1].elements[0];
  assert.equal(denseSources.tag, 'markdown');
  assert.ok(denseSources.content.includes('https://example.com/group(1)/result-8>'));
  assert.ok(denseSources.content.includes('[\\[来源\\] &lt;at id=all&gt;]'));
  assert.ok(!denseContent.includes('<at '));
  assert.ok(denseContent.includes('https://example.com/group(12)/result-8>'));
  assert.ok(!denseContent.includes('"tag":"button"'));

  const longSources = {
    ...dense,
    toolCalls: {
      ...dense.toolCalls,
      calls: dense.toolCalls.calls.map((call) => ({
        ...call,
        sources: call.sources.map((source) => ({ ...source, url: `${source.url}/${'details/'.repeat(55)}` })),
      })),
    },
  };
  assert.equal(await transport.updateProgress!(msg, receipt!, longSources), true);
  const longContent = (sent[9].body as { content: string }).content;
  assert.ok(Buffer.byteLength(longContent) <= 30 * 1024);
  const longElements = JSON.parse(longContent).body.elements;
  assert.deepEqual(longElements[1], { tag: 'markdown', content: dense.answer });
  const longTools = longElements[0].elements[0];
  assert.equal(longTools.header.title.content, '调用了 15 次工具');
  assert.equal(longTools.elements.length, 13);
  assert.ok(longContent.includes('https://example.com/group(1)/result-2/'));
  assert.ok(longContent.includes('https://example.com/group(12)/result-2/'));
  assert.ok(!longContent.includes('https://example.com/group(12)/result-3/'));

  await transport.removeReaction!(msg, 'platform-reaction-id');
  await transport.removeNotice!(msg, { messageId: 'om_notice', chatId: msg.chatId });
  assert.deepEqual(
    sent.slice(10).map(({ path, method }) => [method, path]),
    [
      ['delete', '/open-apis/im/v1/messages/om_event/reactions/platform-reaction-id'],
      ['delete', '/open-apis/im/v1/messages/om_notice'],
    ],
  );
  result = { code: 231011 };
  await transport.removeReaction!(msg, 'platform-reaction-id');
  result = { code: 230110 };
  await transport.removeNotice!(msg, { messageId: 'om_notice', chatId: msg.chatId });
  await transport.stop();
  await assert.rejects(transport.acknowledge(msg, 'OK'), /连接已停止/);
  assert.equal(sent.length, 14);
});

test('飞书在同一张卡片流式更新并折叠已完成的执行过程', async (t) => {
  const { transport, sent } = await connectFeishu(t, () => cardReceiptResponse);
  const view = { title: '执行中', details: '已接收 → 执行中' };
  const receipt = await transport.startProgress!(msg, view);
  assert.ok(receipt);
  const runningCall = { title: '项目搜索', status: '执行中', detail: '范围：server' };
  const streamed: ProgressView = {
    ...view,
    timeline: [
      { type: 'text', text: '\n先查找 <at id=all></at>\n' },
      { type: 'tool', call: runningCall },
      { type: 'text', text: '**找到结果**' },
    ],
  };
  const editCard = async (progress: ProgressView) => {
    assert.equal(await transport.updateProgress!(msg, receipt!, progress), true);
    const edit = sent.at(-1)!;
    assert.equal(edit.method, 'patch');
    assert.equal(edit.path, '/open-apis/im/v1/messages/om_card');
    return JSON.parse((edit.body as { content: string }).content).body.elements;
  };
  const [stage, intro, inlineTool, text, ...rest] = await editCard(streamed);
  assert.equal(stage.text.content, '执行中');
  assert.deepEqual(intro, { tag: 'markdown', content: '先查找 &lt;at id=all>&lt;/at>' });
  assert.equal(inlineTool.tag, 'collapsible_panel');
  assert.equal(inlineTool.expanded, false);
  assert.equal(inlineTool.header.title.content, '项目搜索 · 执行中');
  assert.equal(inlineTool.elements[0].text.content, '范围：server');
  assert.deepEqual(text, { tag: 'markdown', content: '**找到结果**' });
  assert.deepEqual(rest, []);

  const [completedProcess, finalAnswer, ...afterAnswer] = await editCard({
    ...streamed,
    title: '已完成',
    timeline: [
      streamed.timeline![0],
      { type: 'tool', call: { ...runningCall, status: '已完成' } },
      { type: 'tool', call: { title: '执行命令', status: '已完成' } },
    ],
    answer: '**找到结果**',
  });
  assert.equal(completedProcess.tag, 'collapsible_panel');
  assert.equal(completedProcess.header.title.content, '已完成');
  assert.equal(completedProcess.expanded, false);
  assert.equal(completedProcess.elements.length, 3);
  const [completedIntro, completedTool, completedCommand] = completedProcess.elements;
  assert.deepEqual(completedIntro, intro);
  assert.equal(completedTool.tag, 'collapsible_panel');
  assert.equal(completedTool.header.title.content, '项目搜索 · 已完成');
  assert.equal(completedTool.element_id, inlineTool.element_id);
  assert.equal(completedCommand.text.content, '执行命令 · 已完成');
  assert.deepEqual(finalAnswer, text);
  assert.deepEqual(afterAnswer, []);

  const answerOnly = { ...view, title: '已完成', answer: '**找到结果**' };
  assert.deepEqual(await editCard(answerOnly), [text]);
  assert.deepEqual(await editCard({
    ...answerOnly, timeline: [{ type: 'text', text: ' \n ' }],
  }), [text]);
  assert.deepEqual(await editCard({ ...answerOnly, answer: undefined }), [
    { tag: 'div', text: { tag: 'plain_text', content: '已完成' } },
  ]);
  for (const title of ['失败', '已取消', '等待批准']) {
    assert.deepEqual(await editCard({ ...answerOnly, title }), [
      { tag: 'div', text: { tag: 'plain_text', content: title } },
      text,
    ]);
  }

  const compactTimeline = await editCard({
    title: '已完成',
    details: '执行中 → 已完成',
    toolCalls: denseToolCalls,
    answer: '回合结果',
    timeline: [
      { type: 'text', text: denseAnswer },
      ...denseToolCalls.calls.map((call) => ({ type: 'tool' as const, call })),
    ],
  });
  assert.equal(compactTimeline[0].elements[0].tag, 'markdown');
  assert.equal(compactTimeline[0].elements[0].content === denseAnswer, true);
  assert.equal(compactTimeline[0].elements[1].elements[0].tag, 'markdown');
  assert.deepEqual(compactTimeline.at(-1), { tag: 'markdown', content: '回合结果' });
  const sentBeforeOversized = sent.length;
  assert.equal(await transport.updateProgress!(msg, receipt!, {
    ...streamed, title: '已完成', answer: '**找到结果**', timeline: [{ type: 'text', text: '文'.repeat(11000) }],
  }), false);
  assert.equal(await transport.updateProgress!(msg, receipt!, {
    ...streamed, timeline: Array.from({ length: 200 }, () => ({ type: 'text', text: '短段落' })),
  }), false);
  assert.equal(sent.length, sentBeforeOversized);
});
