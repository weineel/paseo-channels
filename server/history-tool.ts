import type { AgentToolDefinition } from '@getpaseo/plugin/server';
import { z } from 'zod';
import type { Bridge } from './bridge.ts';
import { ActionError } from './errors.ts';
import { feishuHistoryToolName, rootAttachmentToolName } from './history-context.ts';
import { ownsActiveChannelTurn } from './paseo.ts';

const input = z.object({
  requestKey: z.string().regex(/^channel-[a-f0-9]{64}$/),
  pageToken: z.string().min(1).max(8192).optional(),
}).strict();

export function feishuHistoryTool(bridge: Bridge): AgentToolDefinition {
  return {
    name: feishuHistoryToolName,
    title: '读取飞书会话历史',
    description: '读取发起本轮请求的飞书群主线、话题或机器人私聊的上一页消息。使用本轮附带的 requestKey，首读省略 pageToken，续页使用上次返回的 nextPageToken。',
    input,
    async execute(args, { agent, paseo, signal }) {
      const parsed = input.safeParse(args);
      if (!parsed.success) return { isError: true, text: '请使用本轮附带的 requestKey 和该次查询返回的续页令牌。' };
      const { requestKey, pageToken } = parsed.data;
      const source = paseo.agents.ref(agent.id);
      const result = await bridge.readFeishuHistory(
        agent.id,
        requestKey,
        (job) => ownsActiveChannelTurn(source, job.key, job.message.text, job.turnId),
        pageToken,
        signal,
      );
      return { text: JSON.stringify(result) };
    },
  };
}

const attachmentInput = z.object({
  requestKey: input.shape.requestKey,
  indexes: z.array(z.int().positive()).min(1).max(10),
}).strict();

export function feishuRootAttachmentTool(bridge: Bridge): AgentToolDefinition {
  return {
    name: rootAttachmentToolName,
    title: '读取飞书话题首帖附件',
    description: '仅按需获取当前飞书话题的首帖文件。使用本轮 requestKey 和首帖清单中的序号 indexes。用文件或看图工具读取结果。不要对外展示路径。',
    input: attachmentInput,
    async execute(args, { agent, paseo, signal }) {
      const parsed = attachmentInput.safeParse(args);
      if (!parsed.success) return { isError: true, text: '请提供本轮 requestKey 和 1 至 10 个附件序号。' };
      try {
        const source = paseo.agents.ref(agent.id);
        const text = await bridge.readRootAttachments(
          agent.id, parsed.data.requestKey,
          job => ownsActiveChannelTurn(source, job.key, job.message.text, job.turnId),
          parsed.data.indexes, signal,
        );
        return { text };
      } catch (error) {
        return { isError: true, text: error instanceof ActionError ? error.publicMessage : '首帖附件暂时无法读取。' };
      }
    },
  };
}
