import { isAbsolute, relative, sep } from 'node:path';
import type { PaseoAgentHandle } from '@getpaseo/client';
import type { ProgressToolCall, ProgressToolCalls } from '../shared/channel.ts';

type Entries = Awaited<ReturnType<PaseoAgentHandle['timeline']['refetch']>>['entries'];
type ToolCall = Extract<Entries[number]['item'], { type: 'tool_call' }>;

const toolKinds = {
  shell: '执行命令', read: '读取文件', edit: '编辑文件', write: '写入文件', search: '搜索',
  fetch: '获取网页', worktree_setup: '准备工作区', sub_agent: '调用子智能体', plan: '更新计划',
  plain_text: undefined, unknown: undefined,
};
const toolStates = { running: '执行中', completed: '已完成', failed: '失败', canceled: '已取消' };
const searchKinds = { web_search: '网页搜索', grep: '项目搜索', glob: '匹配文件', search: '搜索' };
const credentialWords = /(?:^|[ /._-])(?:auth(?:orization)?|bearer|api[ _-]?keys?|credentials?|password|passwd|private[ _-]?key|secrets?|tokens?)(?:$|[ /._-])/i;
const credentialTerms = /密钥|密码|口令|验证码|令牌|授权头|凭据/u;
const credentialShapes = /(?:\b(?:sk|pk|gh[pousr]|github_pat|xox[baprs])[-_][a-z0-9_-]{8,}|\b(?:AKIA|ASIA)[a-z0-9]{16}\b|[a-z0-9_-]{28,})/i;
const gitAction = /^git (?:status|diff|log|show|branch|rev-parse)(?: --(?:short|branch|check|stat|name-only|oneline)){0,4}(?= |$)/;
const shellAction = /^(?:(?:npm|pnpm|yarn|bun) (?:test|run|build|lint|typecheck)|cat|find|grep|head|ls|pwd|rg|sed|tail|wc)(?= |$)/;

function canDisplay(value: string) {
  return !credentialWords.test(value) && !credentialTerms.test(value) && !credentialShapes.test(value);
}

function toolCategory(call: ToolCall) {
  const kind = call.detail?.type;
  return kind && Object.hasOwn(toolKinds, kind) ? toolKinds[kind] : undefined;
}

export function collectToolCalls(entries: Entries) {
  const calls = new Map<string, ToolCall>();
  for (const { item } of entries) {
    if (item.type !== 'tool_call' || !item.callId || !Object.hasOwn(toolStates, item.status)) continue;
    calls.set(item.callId, item);
  }
  return [...calls.values()];
}

export function restoreToolProgress(tools: string): ProgressToolCalls {
  const rows = tools.split('\n');
  const omitted = Number(/^另有 (\d+) 个较早的工具调用$/.exec(rows[0])?.[1]) || 0;
  const calls: ProgressToolCall[] = [];
  for (const row of rows) {
    const [name, status] = row.split(' · ');
    if (!Object.values(toolStates).includes(status)) continue;
    const category = Object.values(toolKinds).includes(name) ? name : '工具';
    calls.push({ title: `${category} #${omitted + calls.length + 1}`, status });
  }
  const activeTitle = calls.findLast((call) => call.status === '执行中')?.title;
  return { calls, omitted, ...(activeTitle && { activeTitle }) };
}

function workspacePath(value: string, cwd?: string) {
  if (typeof value !== 'string' || /\p{C}/u.test(value)) return;
  if (isAbsolute(value) && (!cwd || !isAbsolute(cwd))) return;
  const path = (isAbsolute(value) && cwd ? relative(cwd, value) : value)
    .split(sep).join('/').replace(/^\.\//, '');
  if (
    !/^[\p{L}\p{M}\p{N} ./_-]{1,96}$/u.test(path) ||
    !path.split('/').every((part) => part && part !== '.' && part !== '..') ||
    (/ /.test(path) && !/[/.]/.test(path)) ||
    /(?:^|\/)\.(?:env|ssh|aws|local|config|netrc|npmrc|pypirc)(?:[./]|$)/i.test(path) ||
    !canDisplay(path)
  ) return;
  return path;
}

function publicCommand(value: string) {
  if (typeof value !== 'string' || /\p{C}/u.test(value)) return;
  // Only echo known operations and flags. The remaining shell arguments may be credentials or content.
  const command = value.trim();
  return (gitAction.exec(command) ?? shellAction.exec(command))?.[0];
}

function actionSummary(category: string, action: string, status: string, supplementary: string[] = []): ProgressToolCall {
  const characters = Array.from(action);
  const short = characters.length > 42 ? `${characters.slice(0, 42).join('')}…` : action;
  const detail = (short === action ? supplementary : [action, ...supplementary]).join('\n');
  return { title: `${category} · ${short}`, status, ...(detail && { detail }) };
}

function publicToolCall(call: ToolCall, sequence: number, cwd?: string): ProgressToolCall {
  const status = toolStates[call.status];
  const category = toolCategory(call) ?? '工具';
  const source = call.detail;
  if (source?.type === 'search') {
    const { toolName, query } = source;
    const searchKind = toolName && Object.hasOwn(searchKinds, toolName) ? searchKinds[toolName] : category;
    if (
      typeof query === 'string' && /\p{L}/u.test(query) && query !== call.name &&
      /^[\p{L}\p{M}\p{N} ._-]{1,96}$/u.test(query) && canDisplay(query)
    ) {
      return actionSummary(searchKind, query.trim(), status);
    }
    return { title: `${searchKind} #${sequence}`, status };
  }
  if (source?.type === 'shell') {
    const command = publicCommand(source.command);
    if (command) {
      const summary = actionSummary(category, command, status);
      if (command !== source.command.trim()) {
        summary.title += `${summary.detail ? '' : ' …'} #${sequence}`;
      }
      return summary;
    }
  }
  if (source?.type === 'read' || source?.type === 'edit' || source?.type === 'write') {
    const path = source.filePath !== call.name && workspacePath(source.filePath, cwd);
    if (path) {
      const range: string[] = [];
      if (source.type === 'read') {
        if (Number.isSafeInteger(source.offset)) range.push(`起始位置 · ${source.offset}`);
        if (Number.isSafeInteger(source.limit)) range.push(`读取上限 · ${source.limit}`);
      }
      return actionSummary(category, path, status, range);
    }
  }
  return { title: `${category} #${sequence}`, status };
}

export function describeToolProgress(calls: ToolCall[], includeToolDetails = false, cwd?: string) {
  const recent = calls.slice(-12);
  const omitted = calls.length - recent.length;
  const rows = recent.map((call) => {
    // A provider display name can contain an entire command or a private path.
    const name = toolCategory(call) ?? (
      !includeToolDetails && /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(call.name) ? call.name : '工具'
    );
    return `${name} · ${toolStates[call.status]}`;
  });
  if (omitted) rows.unshift(`另有 ${omitted} 个较早的工具调用`);
  const tools = rows.join('\n');
  if (!includeToolDetails) return { tools };
  const summaries = recent.map((call, index) => publicToolCall(call, omitted + index + 1, cwd));
  const active = calls.findLastIndex((call) => call.status === 'running');
  const activeTitle = active >= 0
    ? (summaries[active - omitted] ?? publicToolCall(calls[active], active + 1, cwd)).title
    : undefined;
  const toolCalls: ProgressToolCalls = { calls: summaries, omitted, ...(activeTitle && { activeTitle }) };
  return { tools, toolCalls };
}
