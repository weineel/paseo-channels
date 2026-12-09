import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from '@getpaseo/plugin/client/ui';
import type { Catalog, Connection, Route } from '../shared/model.ts';
import { discoveriesRpc, recentSendersRpc } from '../shared/rpc.ts';
import { newRoute } from './form.ts';
import { useSettingsTranslation } from './i18n.ts';
import { useResource } from './resources.ts';
import { Picker, RouteFields } from './routes.tsx';

type Group = Connection['groups'][number];
type Direct = Connection['dmOverrides'][number];
type Rule = { tag: 'group'; index: number; group: Group } | { tag: 'dm'; index: number; direct: Direct };

function splitIds(text: string) {
  return [...new Set(text.split(/[\s,，]+/).filter(Boolean))];
}

function RecentSenderPicker({
  connectionId,
  surface,
  senderId,
  onSelect,
}: {
  connectionId: string;
  surface: PluginSurfaceProps;
  senderId: string;
  onSelect(senderId: string): void;
}) {
  const { t } = useSettingsTranslation();
  const getRecentSenders = useRpc(recentSendersRpc);
  const loadIds = useCallback(() => getRecentSenders({ id: connectionId, includeNames: false }), [getRecentSenders, connectionId]);
  const loadNames = useCallback(() => getRecentSenders({ id: connectionId }), [getRecentSenders, connectionId]);
  const senders = useResource(loadIds);
  const names = useResource(senders.data?.length ? loadNames : null);
  const namesById = new Map(names.data?.map(({ senderId: id, name }) => [id, name]));
  const choices = senders.data?.map(({ senderId: id }) => ({ id, name: namesById.get(id) ?? id }));
  if (!choices && !senders.error) return <SettingsRow label={t('recentDirectSenders')} hint={t('loading')} />;

  return (
    <>
      <SettingsAction
        label={t('recentDirectSenders')}
        hint={senders.error ? t('resourceFailed') : !choices?.length ? t('noRecentSenders') : undefined}
        actionLabel={t('refresh')}
        onPress={() => {
          senders.refresh();
          names.refresh();
        }}
      />
      {!!choices?.length && (
        <Picker
          label={t('chooseRecentSender')}
          surface={surface}
          choices={choices}
          value={choices.some(({ id }) => id === senderId) ? senderId : ''}
          onChange={(id) => { if (id) onSelect(id); }}
        />
      )}
    </>
  );
}

export function Rules({
  connection,
  catalog,
  surface,
  saved,
  owner,
  update,
  onEditing,
}: {
  connection: Connection;
  catalog?: Catalog;
  surface: PluginSurfaceProps;
  saved: boolean;
  owner?: string | null;
  update(value: Connection): void;
  onEditing(editing: boolean): void;
}) {
  const { t } = useSettingsTranslation();
  const [rule, setRule] = useState<Rule>();
  const [inputVersion, setInputVersion] = useState(0);
  const [error, setError] = useState<'chooseOrEnterGroupId' | 'enterSenderId'>();
  const discover = useRpc(discoveriesRpc);
  const load = useCallback(
    () => discover({ id: connection.id, includeConfigured: true }),
    [discover, connection.id],
  );
  const hasConfiguredGroups = connection.groups.length > 0;
  const observations = useResource(saved && (hasConfiguredGroups || rule?.tag === 'group') ? load : null);
  const chatNames = new Map<string, string>();
  for (const { chatId, name } of observations.data ?? []) {
    if (name && name !== chatId && !chatNames.has(chatId)) chatNames.set(chatId, name);
  }
  function open(next?: Rule) {
    setRule(next);
    setError(undefined);
    setInputVersion((value) => value + 1);
    onEditing(!!next);
    if (next?.tag === 'group' && hasConfiguredGroups && saved) observations.refresh();
  }
  function apply(remove = false) {
    if (!rule) return;
    if (rule.tag === 'group') {
      const groups = [...connection.groups];
      if (remove) groups.splice(rule.index, 1);
      else {
        if (!rule.group.chatId.trim()) {
          setError('chooseOrEnterGroupId');
          return;
        }
        groups.splice(rule.index, 1, rule.group);
      }
      update({ ...connection, groups });
    } else {
      const dmOverrides = [...connection.dmOverrides];
      if (remove) dmOverrides.splice(rule.index, 1);
      else {
        if (!rule.direct.senderId.trim()) {
          setError('enterSenderId');
          return;
        }
        dmOverrides.splice(rule.index, 1, rule.direct);
      }
      update({ ...connection, dmOverrides });
    }
    open();
  }
  if (!rule)
    return (
      <>
        <SettingsSection title={t('enabledGroups')}>
          <SettingsCard>
            {connection.groups.map((group, index) => (
              <SettingsAction
                key={group.chatId + index}
                label={chatNames.get(group.chatId) ?? group.chatId}
                hint={t(group.accessMode === 'blocklist' ? 'blocklistSummary' : 'allowlistSummary', {
                  count: group.members.length,
                })}
                actionLabel={t('edit')}
                onPress={() => open({ tag: 'group', index, group })}
              />
            ))}
            <SettingsAction
              label={t('groupMembers')}
              actionLabel={t('addGroup')}
              onPress={() =>
                open({
                  tag: 'group',
                  index: connection.groups.length,
                  group: { chatId: '', members: [], separateThreads: false },
                })
              }
            />
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={t('directMessageDestinations')}>
          <SettingsCard>
            {connection.dmOverrides.map((direct, index) => (
              <SettingsAction
                key={direct.senderId + index}
                label={direct.senderId}
                actionLabel={t('edit')}
                onPress={() => open({ tag: 'dm', index, direct })}
              />
            ))}
            <SettingsAction
              label={t(connection.channel === 'feishu' ? 'feishuDirectMessageDestinationsHint' : 'directMessageDestinationsHint')}
              actionLabel={t('addDirectMessage')}
              onPress={() =>
                open({
                  tag: 'dm',
                  index: connection.dmOverrides.length,
                  direct: { senderId: '', route: newRoute('agent') },
                })
              }
            />
          </SettingsCard>
        </SettingsSection>
      </>
    );
  const selectedRoute =
    rule.tag === 'group' ? (rule.group.route ?? connection.route) : rule.direct.route;
  const directSender = rule.tag === 'dm' ? rule.direct.senderId.trim() : '';
  const showHistoryWarning = connection.channel === 'feishu' && Boolean(
    directSender && directSender !== owner && selectedRoute?.kind === 'agent' && selectedRoute.agentId,
  );
  const editingExisting =
    rule.index < (rule.tag === 'group' ? connection.groups : connection.dmOverrides).length;
  const recent = (observations.data ?? []).filter((event) => event.senderId !== undefined);
  const recentChats = new Set(recent.map(({ chatId }) => chatId));
  const members =
    rule.tag === 'group'
      ? [
          ...new Set(
            recent.flatMap(({ chatId, senderId }) =>
              chatId === rule.group.chatId && senderId ? [senderId] : [],
            ),
          ),
        ]
      : [];
  const setGroup = (partial: Partial<Group>) => {
    if (rule.tag === 'group') setRule({ ...rule, group: { ...rule.group, ...partial } });
  };
  const blocklist = rule.tag === 'group' && rule.group.accessMode === 'blocklist';
  const { colors } = surface.theme;
  const actions = [
    ...(editingExisting ? [{
      label: t('removeRule'),
      hint: t('removeRuleHint'),
      tone: 'danger',
      onPress: () => apply(true),
    }] : []),
    { label: t('cancel'), hint: t('discardRule'), tone: 'neutral', onPress: () => open() },
    { label: t('applyRule'), hint: t('applyRuleHint'), tone: 'primary', onPress: () => apply() },
  ];
  return (
    <SettingsSection title={rule.tag === 'group' ? t('editGroup') : t('editDirectMessage')}>
      <SettingsCard>
        {rule.tag === 'group' ? (
          <>
            {saved && (
              <SettingsAction
                label={t('recentlyMentionedBot')}
                hint={observations.error ? t('resourceFailed') : undefined}
                actionLabel={t('refresh')}
                onPress={observations.refresh}
              />
            )}
            {!!recentChats.size && (
              <Picker
                label={t('chooseRecentGroup')}
                surface={surface}
                choices={[...recentChats].map((id) => ({ id, name: chatNames.get(id) ?? id }))}
                value={recentChats.has(rule.group.chatId) ? rule.group.chatId : ''}
                onChange={(chatId) => {
                  setGroup({ chatId, members: [] });
                  setInputVersion((value) => value + 1);
                }}
              />
            )}
            <SettingsInput
              key={`chat-${inputVersion}`}
              label={t('groupId')}
              initialValue={rule.group.chatId}
              onChangeText={(chatId) => setGroup({ chatId })}
            />
            <SettingsSelect
              label={t('groupAccessMode')}
              value={rule.group.accessMode ?? 'allowlist'}
              options={[
                { value: 'allowlist', label: t('allowlist') },
                { value: 'blocklist', label: t('blocklist') },
              ]}
              onValueChange={(accessMode) => setGroup({ accessMode })}
            />
            <SettingsInput
              key={`members-${inputVersion}`}
              label={t(blocklist ? 'blockedMembers' : 'allowedMembers')}
              hint={t(blocklist ? 'blockedMembersHint' : 'allowedMembersHint')}
              initialValue={rule.group.members.join(', ')}
              onChangeText={(text) => setGroup({ members: splitIds(text) })}
            />
            {!!members.length && (
              <Picker
                label={t(blocklist ? 'blockRecentSender' : 'allowRecentSender')}
                surface={surface}
                choices={members.map((id) => ({ id, name: id }))}
                value=""
                onChange={(id) => {
                  if (!id) return;
                  setGroup({ members: [...new Set([...rule.group.members, id])] });
                  setInputVersion((value) => value + 1);
                }}
              />
            )}
            <RouteFields
              surface={surface}
              value={rule.group.route}
              catalog={catalog}
              onChange={(route) => setGroup({ route })}
              emptyLabel={t('useConnectionDefault')}
            />
            {connection.channel === 'feishu' && selectedRoute && selectedRoute.kind !== 'agent' && (
              <SettingsSwitch
                label={t('separateThreads')}
                value={rule.group.separateThreads}
                onValueChange={(separateThreads) => setGroup({ separateThreads })}
              />
            )}
          </>
        ) : (
          <>
            {saved && owner && connection.channel === 'feishu' && (
              <RecentSenderPicker
                connectionId={connection.id}
                surface={surface}
                senderId={directSender}
                onSelect={(senderId) => {
                  setRule({ ...rule, direct: { ...rule.direct, senderId } });
                  setInputVersion((value) => value + 1);
                }}
              />
            )}
            <SettingsInput
              key={`sender-${inputVersion}`}
              label={t('senderId')}
              initialValue={rule.direct.senderId}
              onChangeText={(senderId) => setRule({ ...rule, direct: { ...rule.direct, senderId } })}
            />
            <RouteFields
              surface={surface}
              required
              value={rule.direct.route}
              catalog={catalog}
              onChange={(route?: Route) => {
                if (route) setRule({ ...rule, direct: { ...rule.direct, route } });
              }}
            />
            {showHistoryWarning && <SettingsRow label={t('directChatHistoryWarning')} />}
          </>
        )}
        {error && <SettingsRow label={t(error)} />}
        <View
          role="group"
          accessibilityLabel={t('ruleActions')}
          style={{
            flexDirection: 'row',
            justifyContent: 'flex-end',
            gap: 8,
            paddingHorizontal: 16,
            paddingVertical: 10,
            borderTopWidth: 1,
            borderTopColor: colors.border,
          }}
        >
          {actions.map(({ label, hint, tone, onPress }) => (
            <Pressable
              key={tone}
              accessibilityRole="button"
              accessibilityHint={hint}
              onPress={onPress}
              style={{
                minHeight: surface.layout.platform === 'web' ? 36 : 44,
                flexShrink: 1,
                justifyContent: 'center',
                paddingHorizontal: 12,
                paddingVertical: 5,
                borderWidth: 1,
                borderColor: tone === 'primary' ? colors.accent : colors.border,
                borderRadius: 999,
                backgroundColor: tone === 'primary' ? colors.accent : colors.surface1,
              }}
            >
              <Text style={{
                color: tone === 'primary' ? colors.accentForeground : tone === 'danger' ? colors.statusDanger : colors.foreground,
                fontSize: 13,
                fontWeight: '600',
                textAlign: 'center',
              }}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}
