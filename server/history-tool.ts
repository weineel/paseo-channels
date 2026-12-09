import type { AgentToolDefinition } from '@getpaseo/plugin/server';
import { z } from 'zod';
import type { Bridge } from './bridge.ts';
import { feishuHistoryToolName } from './history-context.ts';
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
