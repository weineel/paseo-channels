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
import { useResource } from './resources.ts';
import { Picker, RouteFields } from './routes.tsx';

type Group = Connection['groups'][number];
type Direct = Connection['dmOverrides'][number];
type Rule = { tag: 'group'; index: number; group: Group } | { tag: 'dm'; index: number; direct: Direct };

function splitIds(text: string) {
  return [...new Set(text.split(/[\s,，]+/).filter(Boolean))];
}

function groupAccessSummary(group: Group) {
  const count = group.members.length;
  if (group.accessMode === 'blocklist') {
    return count ? `黑名单 · 已禁止 ${count} 人` : '黑名单 · 所有群成员均可调用';
  }
  return count ? `白名单 · 已列入 ${count} 人` : '白名单 · 仅连接所有者可调用';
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
  const [rule, setRule] = useState<Rule>();
  const [inputVersion, setInputVersion] = useState(0);
  const [error, setError] = useState('');
  const discover = useRpc(discoveriesRpc);
  const load = useCallback(() => discover({ id: connection.id }), [discover, connection.id]);
  const observations = useResource(saved && rule?.tag === 'group' ? load : null);
  function open(next?: Rule) {
    setRule(next);
    setError('');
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
          setError('请选择群或填写群 ID');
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
          setError('请填写发送者 ID');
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
        <SettingsSection title="已启用的群">
          <SettingsCard>
            {connection.groups.map((group, index) => (
              <SettingsAction
                key={group.chatId + index}
                label={group.chatId}
                hint={groupAccessSummary(group)}
                actionLabel="编辑"
                onPress={() => open({ tag: 'group', index, group })}
              />
            ))}
            <SettingsAction
              label="群授权规则"
              actionLabel="添加群"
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
        <SettingsSection title="私聊去向">
          <SettingsCard>
            {connection.dmOverrides.map((direct, index) => (
              <SettingsAction
                key={direct.senderId + index}
                label={direct.senderId}
                actionLabel="编辑"
                onPress={() => open({ tag: 'dm', index, direct })}
              />
            ))}
            <SettingsAction
              label="为已获准的私聊指定去向"
              actionLabel="添加私聊"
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
    <SettingsSection title={rule.tag === 'group' ? '编辑群规则' : '编辑私聊去向'}>
      <SettingsCard>
        {rule.tag === 'group' ? (
          <>
            {saved && (
              <SettingsAction
                label="最近 @ 此机器人的群"
                hint={observations.error || undefined}
                actionLabel="刷新"
                onPress={observations.refresh}
              />
            )}
            {!!chats.size && (
              <Picker
                label="选择最近的群"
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
              label="群 ID"
              initialValue={rule.group.chatId}
              onChangeText={(chatId) => setGroup({ chatId })}
            />
            <SettingsSelect
              label="群授权模式"
              value={rule.group.accessMode ?? 'allowlist'}
              options={[
                { value: 'allowlist', label: '白名单' },
                { value: 'blocklist', label: '黑名单' },
              ]}
              onValueChange={(accessMode) => setGroup({ accessMode })}
            />
            <SettingsInput
              key={`members-${inputVersion}`}
              label={blocklist ? '禁止调用的成员 ID' : '允许调用的成员 ID'}
              hint={
                blocklist
                  ? '留空时，所有群成员均可 @ 机器人。名单内成员（包括连接所有者）不能在本群调用。多个 ID 用逗号分隔。'
                  : '仅连接所有者和名单内成员可在本群 @ 机器人。多个 ID 用逗号分隔。'
              }
              initialValue={rule.group.members.join(', ')}
              onChangeText={(text) => setGroup({ members: splitIds(text) })}
            />
            {!!members.length && (
              <Picker
                label={blocklist ? '从近期发送者中添加到黑名单' : '从近期发送者中添加到白名单'}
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
              emptyLabel="沿用连接默认去向"
            />
            {connection.channel === 'feishu' && selectedRoute && selectedRoute.kind !== 'agent' && (
              <SettingsSwitch
                label="每个话题独立会话"
                value={rule.group.separateThreads}
                onValueChange={(separateThreads) => setGroup({ separateThreads })}
              />
            )}
          </>
        ) : (
          <>
            <SettingsInput
              label="发送者 ID"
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
        {!!error && <SettingsRow label={error} />}
        <SettingsAction label="将规则应用到连接草稿" actionLabel="应用规则" onPress={() => apply()} />
        {editingExisting && (
          <SettingsAction label="从此连接解除绑定" actionLabel="移除规则" onPress={() => apply(true)} />
        )}
        <SettingsAction label="放弃本次规则编辑" actionLabel="取消" onPress={() => open()} />
      </SettingsCard>
    </SettingsSection>
  );
}
