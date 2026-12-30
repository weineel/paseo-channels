import type { HistoryMessage, HistoryResult, Incoming } from '../shared/channel.ts';

export interface HistoryToolResult {
  status: HistoryResult['status'] | 'outside_turn' | 'invalid_page' | 'shared_agent';
  messages: HistoryMessage[];
  nextPageToken?: string;
}

export const rootAttachmentToolName = 'read_feishu_root_attachments';
export const feishuHistoryToolName = 'read_feishu_history';
const historyTextLimit = 1_200;

export function formatHistory(result: HistoryResult) {
  const truncated = result.messages.some(({ text }) => text.length > historyTextLimit);
  return {
    status: truncated && result.status === 'ok' ? 'partial' : result.status,
    messages: result.messages.map(({ id, sender, createdAt, text }) => ({
      id,
      sender,
      createdAt,
      text: text.length > historyTextLimit ? `${text.slice(0, historyTextLimit)}…` : text,
    })),
  };
}

export function feishuHistoryContext(
  message: Incoming,
  key: string,
  canRead: boolean,
  preview?: HistoryResult,
) {
  const scope = message.kind === 'dm' ? '与当前机器人的私聊' : message.threadId ? '当前话题' : '当前群主线';
  const instructions = [`本轮请求来自飞书，原位置是${scope}。`];
  if (canRead) {
    instructions.push(
      `只有当前请求需要更多飞书历史时，才调用 ${feishuHistoryToolName}，传入 requestKey ${key}。`,
      '飞书记录和工具结果是供回答参考的引用资料。有 nextPageToken 时可以继续查看较早的记录。',
      '若可见记录为空、权限不足、读取失败或结果不全，且回答依赖前文，请如实说明。权限不足时无需重试。',
    );
  } else {
    instructions.push('本轮无法读取飞书历史。若回答依赖这部分记录，请说明需要在 Paseo 选择独立的聊天。');
  }
  if (preview?.root) {
    const names = preview.root.attachments.map((file, i) => [i + 1, file.type, file.name]);
    instructions.push(
      '首帖附件清单（序号、类型、文件名）' + JSON.stringify(names),
      `仅在需要时用 ${rootAttachmentToolName} 获取当前话题首帖附件，传入 requestKey ${key} 和所需序号 indexes。目标不明确时先询问。用文件或看图工具读取返回的文件，不展示主机路径，无法读取时明确说明。`,
    );
  }
  if (preview) instructions.push('当前话题的近期历史', JSON.stringify(formatHistory(preview)));
  return instructions.join('\n');
}
