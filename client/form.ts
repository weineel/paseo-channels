import type { Channel, Credentials } from '../shared/channel.ts';
import { channelFields } from '../shared/channel-fields.ts';
import type { Connection, Launch, Route } from '../shared/model.ts';
import { SettingsError } from './i18n.ts';

export function readCredentials(
  channel: Channel,
  input: Credentials,
  allowEmpty: boolean,
) {
  const result: Credentials = {};
  if (allowEmpty && Object.values(input).every((value) => !value.trim())) return undefined;
  for (const field of channelFields[channel]) {
    const value = input[field.key]?.trim();
    if (!value) throw new SettingsError((t) => t('enterCredential', { field: field.label }));
    result[field.key] = value;
  }
  return result;
}

export function effectiveThreads(channel: Channel, separate: boolean, route?: Route) {
  return channel === 'feishu' && separate && !!route && route.kind !== 'agent';
}

export function newLaunch(): Launch {
  return { kind: 'provider', provider: '', model: '' };
}

export function newRoute(kind: Route['kind']): Route {
  if (kind === 'agent') return { kind, agentId: '', share: false };
  if (kind === 'workspace') return { kind, workspaceId: '', launch: newLaunch() };
  return { kind, projectId: '', launch: newLaunch() };
}

export function normalizeConnection(value: Connection): Connection {
  if (!value.name.trim()) throw new SettingsError((t) => t('enterConnectionName'));
  if (value.groups.some((group) => !group.chatId.trim()))
    throw new SettingsError((t) => t('enterEveryGroupId'));
  if (value.dmOverrides.some((dm) => !dm.senderId.trim()))
    throw new SettingsError((t) => t('enterEverySenderId'));
  const groupIds = value.groups.map((group) => group.chatId.trim());
  const dmIds = value.dmOverrides.map((dm) => dm.senderId.trim());
  if (new Set(groupIds).size !== groupIds.length || new Set(dmIds).size !== dmIds.length) {
    throw new SettingsError((t) => t('duplicateRule'));
  }
  return {
    id: value.id,
    channel: value.channel,
    name: value.name.trim(),
    enabled: value.enabled,
    progressEnabled: value.progressEnabled,
    answerPlacement: value.answerPlacement,
    progressDetail: value.progressDetail,
    ...(value.channel === 'dingtalk' && { cardTemplateId: value.cardTemplateId?.trim() || undefined }),
    ...(value.channel === 'feishu'
      ? {
          receiptFeedback: value.receiptFeedback,
          receiptEmoji: value.receiptEmoji,
          removeStartReceipt: value.removeStartReceipt,
          completionReaction: value.completionReaction,
          feishuPrivateAccess: value.feishuPrivateAccess,
        }
      : {}),
    route: value.route,
    groups: value.groups.map((group) => ({
      ...group,
      chatId: group.chatId.trim(),
      members: [...new Set(group.members.map((member) => member.trim()).filter(Boolean))],
      separateThreads: effectiveThreads(
        value.channel,
        group.separateThreads,
        group.route ?? value.route,
      ),
    })),
    dmOverrides: value.dmOverrides.map((dm) => ({ ...dm, senderId: dm.senderId.trim() })),
  };
}
