import type { Channel, Credentials } from '../shared/channel.ts';
import { channelFields } from '../shared/channel-fields.ts';
import {
  defaultFeedbackSettings,
  defaultFeishuReceiptEmoji,
  defaultFeishuReceiptFeedback,
  type Connection,
  type Launch,
  type Route,
} from '../shared/model.ts';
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
  const normalized = normalizeConnectionFields(value);
  if (!normalized.name) throw new SettingsError((t) => t('enterConnectionName'));
  if (normalized.groups.some((group) => !group.chatId))
    throw new SettingsError((t) => t('enterEveryGroupId'));
  if (normalized.dmOverrides.some((dm) => !dm.senderId))
    throw new SettingsError((t) => t('enterEverySenderId'));
  const groupIds = normalized.groups.map((group) => group.chatId);
  const dmIds = normalized.dmOverrides.map((dm) => dm.senderId);
  if (new Set(groupIds).size !== groupIds.length || new Set(dmIds).size !== dmIds.length) {
    throw new SettingsError((t) => t('duplicateRule'));
  }
  return normalized;
}

function normalizeConnectionFields(value: Connection): Connection {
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
          feishuAttachments: value.feishuAttachments ?? true,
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

function comparableConnection(value: Connection) {
  const normalized = normalizeConnectionFields(value);
  // Older connections can omit fields whose values the editor displays as defaults.
  return {
    ...normalized,
    progressEnabled: normalized.progressEnabled ?? defaultFeedbackSettings.progressEnabled,
    answerPlacement: normalized.answerPlacement ?? defaultFeedbackSettings.answerPlacement,
    progressDetail: normalized.progressDetail ?? defaultFeedbackSettings.progressDetail,
    ...(normalized.channel === 'feishu' && {
      receiptFeedback: normalized.receiptFeedback ?? defaultFeishuReceiptFeedback,
      receiptEmoji: normalized.receiptEmoji ?? defaultFeishuReceiptEmoji,
      removeStartReceipt: normalized.removeStartReceipt ?? defaultFeedbackSettings.removeStartReceipt,
      completionReaction: normalized.completionReaction ?? defaultFeedbackSettings.completionReaction,
    }),
    groups: normalized.groups.map((group) => ({
      ...group,
      accessMode: group.accessMode ?? 'allowlist',
      members: [...group.members].sort(),
    })),
  };
}

function serializeSettings(value: Connection) {
  return JSON.stringify(comparableConnection(value), (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const settings = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(settings).sort().map((key) => [key, settings[key]]));
  });
}

export function connectionChanged(initial: Connection, draft: Connection, credentials: Credentials) {
  const hasCredentialChanges = channelFields[draft.channel].some(({ key }) => credentials[key]?.trim());
  return hasCredentialChanges || (initial !== draft && serializeSettings(initial) !== serializeSettings(draft));
}
