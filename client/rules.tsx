import { useCallback, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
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
import { discoveriesRpc } from '../shared/rpc.ts';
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

export function Rules({
  connection,
  catalog,
  saved,
  update,
  onEditing,
}: {
  connection: Connection;
  catalog?: Catalog;
  saved: boolean;
  update(value: Connection): void;
  onEditing(editing: boolean): void;
}) {
  const { t } = useSettingsTranslation();
  const [rule, setRule] = useState<Rule>();
  const [inputVersion, setInputVersion] = useState(0);
  const [error, setError] = useState<'chooseOrEnterGroupId' | 'enterSenderId'>();
  const discover = useRpc(discoveriesRpc);
  const load = useCallback(() => discover({ id: connection.id }), [discover, connection.id]);
  const observations = useResource(saved && rule?.tag === 'group' ? load : null);
  function open(next?: Rule) {
    setRule(next);
    setError(undefined);
    setInputVersion((value) => value + 1);
    onEditing(!!next);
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
                label={group.chatId}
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
              label={t('directMessageDestinationsHint')}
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
  const editingExisting =
    rule.index < (rule.tag === 'group' ? connection.groups : connection.dmOverrides).length;
  const chats = new Map(observations.data?.map((event) => [event.chatId, event.name || event.chatId]));
  const members =
    rule.tag === 'group'
      ? [
          ...new Set(
            observations.data
              ?.filter((event) => event.chatId === rule.group.chatId)
              .map((event) => event.senderId),
          ),
        ]
      : [];
  const setGroup = (partial: Partial<Group>) => {
    if (rule.tag === 'group') setRule({ ...rule, group: { ...rule.group, ...partial } });
  };
  const blocklist = rule.tag === 'group' && rule.group.accessMode === 'blocklist';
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
            {!!chats.size && (
              <Picker
                label={t('chooseRecentGroup')}
                choices={[...chats].map(([id, name]) => ({ id, name }))}
                value={chats.has(rule.group.chatId) ? rule.group.chatId : ''}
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
            <SettingsInput
              label={t('senderId')}
              initialValue={rule.direct.senderId}
              onChangeText={(senderId) => setRule({ ...rule, direct: { ...rule.direct, senderId } })}
            />
            <RouteFields
              required
              value={rule.direct.route}
              catalog={catalog}
              onChange={(route?: Route) => {
                if (route) setRule({ ...rule, direct: { ...rule.direct, route } });
              }}
            />
          </>
        )}
        {error && <SettingsRow label={t(error)} />}
        <SettingsAction label={t('applyRuleHint')} actionLabel={t('applyRule')} onPress={() => apply()} />
        {editingExisting && (
          <SettingsAction label={t('removeRuleHint')} actionLabel={t('removeRule')} onPress={() => apply(true)} />
        )}
        <SettingsAction label={t('discardRule')} actionLabel={t('cancel')} onPress={() => open()} />
      </SettingsCard>
    </SettingsSection>
  );
}
