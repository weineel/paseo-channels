import { useCallback, useEffect, useRef, useState } from 'react';
import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  copyText,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from '@getpaseo/plugin/client/ui';
import { channelFields, channelLabels } from '../shared/channel-fields.ts';
import type { Channel, Credentials } from '../shared/channel.ts';
import {
  defaultFeishuReceiptEmoji,
  defaultFeishuReceiptFeedback,
  feishuReceiptEmojis,
  type Catalog,
  type Connection,
  type Options,
  type PublicConnection,
  type Route,
} from '../shared/model.ts';
import {
  branchesRpc,
  catalogRpc,
  listRpc,
  optionsRpc,
  pairRpc,
  removeRpc,
  saveRpc,
} from '../shared/rpc.ts';
import { normalizeConnection, readCredentials } from './form.ts';
import { useResource } from './resources.ts';
import { RouteFields } from './routes.tsx';
import { Rules } from './rules.tsx';

const statuses = { disabled: '已停用', connecting: '连接中', online: '已连接', error: '连接异常' };
const routeReviewNotice = '有消息去向不可用，请重新选择。';
const feishuReceiptModes = [
  { value: 'reaction', label: '在原消息上回应表情' },
  { value: 'text', label: '发送文字提示' },
  { value: 'off', label: '关闭提示' },
] as const;
const channels = (Object.keys(channelLabels) as Channel[]).map((value) => ({
  label: channelLabels[value],
  value,
}));

function createConnection(): Connection {
  // A local form identifier, independent of the platform's bot identity.
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `connection-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return { id, channel: 'feishu', name: '', enabled: true, groups: [], dmOverrides: [] };
}

type OptionsRequest = { provider: string; workspaceId?: string; projectId?: string };

async function validateRoute(
  route: Route,
  catalog: Catalog | undefined,
  options: (input: OptionsRequest) => Promise<Options>,
  branches: (input: { projectId: string }) => Promise<string[]>,
) {
  if (!catalog) throw new Error('Paseo 资源尚未加载，请刷新后再保存去向');
  if (route.kind === 'agent') {
    if (!catalog.agents.some((agent) => agent.id === route.agentId))
      throw new Error('请选择可用的 Paseo 聊天');
    return;
  }
  if (
    route.kind === 'workspace' &&
    !catalog.workspaces.some((workspace) => workspace.id === route.workspaceId)
  ) {
    throw new Error('请选择可用的工作区');
  }
  if (route.kind === 'project') {
    const project = catalog.projects.find((project) => project.id === route.projectId);
    if (!project) throw new Error('请选择可用的项目');
    if (
      route.baseBranch !== undefined &&
      (!project.git || !(await branches({ projectId: project.id })).includes(route.baseBranch))
    ) {
      throw new Error('请选择可用的 worktree 基准分支');
    }
  }
  const launch = route.launch;
  if (launch.kind === 'profile') {
    if (!catalog.profiles.some((profile) => profile.id === launch.profileId))
      throw new Error('请选择可用的 Agent profile');
    return;
  }
  if (!catalog.providers.some((provider) => provider.id === launch.provider))
    throw new Error('请选择可用的 Provider');
  const source =
    route.kind === 'workspace' ? { workspaceId: route.workspaceId } : { projectId: route.projectId };
  const available = await options({ provider: launch.provider, ...source });
  const model = available.models.find((item) => item.id === launch.model);
  if (!model) throw new Error('请选择可用的模型');
  if (
    (model.thinking.length || launch.thinking) &&
    !model.thinking.some((item) => item.id === launch.thinking)
  ) {
    throw new Error('请选择该模型支持的思考强度');
  }
  if (launch.mode && !available.modes.some((item) => item.id === launch.mode))
    throw new Error('请选择可用的运行模式');
}

function Pairing({ bot }: { bot: PublicConnection }) {
  const pair = useRpc(pairRpc);
  const [ticket, setTicket] = useState<{ code: string; expiresAt: number }>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!ticket) return;
    const timer = setTimeout(() => setTicket(undefined), Math.max(0, ticket.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [ticket]);
  async function generate() {
    setPending(true);
    setError('');
    setTicket(undefined);
    try {
      setTicket(await pair({ id: bot.id }));
    } catch {
      setError('生成配对码失败，请检查连接后重试。');
    } finally {
      setPending(false);
    }
  }
  if (bot.owner) return <SettingsRow label="已配对的所有者" hint={bot.owner} />;
  return (
    <>
      <SettingsAction
        label="配对所有者"
        hint="生成后，将配对码私聊发送给这个机器人。"
        actionLabel={ticket ? '重新生成' : '生成配对码'}
        disabled={pending || !bot.enabled || !bot.hasCredentials}
        onPress={() => void generate()}
      />
      {ticket && (
        <SettingsAction
          label={ticket.code}
          hint={`一次性配对码 · 有效至 ${new Date(ticket.expiresAt).toLocaleTimeString()}`}
          actionLabel="复制配对码"
          onPress={() =>
            void copyText(ticket.code).catch(() => setError('复制失败，请手动输入配对码。'))
          }
        />
      )}
      {!!error && <SettingsRow label={error} />}
    </>
  );
}

function ConnectionEditor({
  initial,
  current,
  revision,
  close,
  onSaved,
}: {
  initial: Connection;
  current?: PublicConnection;
  revision?: string;
  close(): void;
  onSaved(): void;
}) {
  const [draft, setDraft] = useState<Connection>(initial);
  const receiptMode = draft.receiptFeedback ?? defaultFeishuReceiptFeedback;
  const [credentials, setCredentials] = useState<Credentials>({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [error, setError] = useState('');
  const save = useRpc(saveRpc),
    remove = useRpc(removeRpc),
    getCatalog = useRpc(catalogRpc);
  const getOptions = useRpc(optionsRpc),
    getBranches = useRpc(branchesRpc);
  const catalog = useResource(useCallback(() => getCatalog({}), [getCatalog]));
  async function submit(action: 'save' | 'remove') {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      if (action === 'remove') {
        if (!revision) return;
        await remove({ id: initial.id, expectedRevision: revision });
      } else {
        const connection = normalizeConnection(draft);
        const replacement = readCredentials(
          connection.channel,
          credentials,
          !!current?.hasCredentials || !connection.enabled,
        );
        const changes: Array<[Route | undefined, Route | undefined]> = [
          [connection.route, initial.route],
        ];
        for (const group of connection.groups) {
          changes.push([
            group.route,
            initial.groups.find((previous) => previous.chatId === group.chatId)?.route,
          ]);
        }
        for (const dm of connection.dmOverrides) {
          changes.push([
            dm.route,
            initial.dmOverrides.find((previous) => previous.senderId === dm.senderId)?.route,
          ]);
        }
        for (const [route, previous] of changes) {
          if (route && route !== previous)
            await validateRoute(route, catalog.data, getOptions, getBranches);
        }
        try {
          await save({
            connection,
            expectedRevision: revision ?? null,
            ...(replacement ? { credentials: replacement } : {}),
          });
        } catch (reason) {
          if (reason instanceof Error && reason.message.includes('连接已更新'))
            throw new Error('此连接已被修改。请返回列表，重新打开后编辑。');
          throw new Error('保存失败，请检查连接配置和 daemon 状态后重试。');
        }
      }
      setCredentials({});
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作失败，请重试。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <SettingsSection title={current ? current.name : '新建机器人连接'}>
        <SettingsCard>
          <SettingsSelect
            label="渠道"
            options={channels}
            value={draft.channel}
            disabled={Boolean(current)}
            onValueChange={(channel) => {
              setCredentials({});
              setDraft({ ...draft, channel });
            }}
          />
          <SettingsInput
            label="连接名称"
            initialValue={draft.name}
            placeholder="例如：研发助手"
            onChangeText={(name) => setDraft((value) => ({ ...value, name }))}
          />
          <SettingsSwitch
            label="启用连接"
            hint={current ? statuses[current.status] : undefined}
            value={draft.enabled}
            onValueChange={(enabled) => setDraft({ ...draft, enabled })}
          />
          {draft.channel === 'feishu' && (
            <>
              <SettingsSelect
                label="处理提示"
                value={receiptMode}
                options={feishuReceiptModes}
                onValueChange={(receiptFeedback) => setDraft({ ...draft, receiptFeedback })}
              />
              {receiptMode === 'reaction' && (
                <SettingsSelect
                  label="回应表情"
                  hint="建议给飞书应用开通 im:message.reactions:write_only（已有 im:message 权限也可）。"
                  value={draft.receiptEmoji ?? defaultFeishuReceiptEmoji}
                  options={feishuReceiptEmojis}
                  onValueChange={(receiptEmoji) => setDraft({ ...draft, receiptEmoji })}
                />
              )}
              <SettingsSwitch
                label="完成后添加 DONE 表情"
                hint="最终答复送达后在原请求上添加 ✅"
                value={draft.completionReaction ?? false}
                onValueChange={(completionReaction) => setDraft({ ...draft, completionReaction })}
              />
            </>
          )}
          {current && <Pairing bot={current} />}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="机器人凭据">
        <SettingsCard>
          {!!current?.lastUnconfirmed && (
            <SettingsRow
              label="有答复未确认送达"
              hint={new Date(current.lastUnconfirmed).toLocaleString() + ' · 请在 Paseo 查看对应聊天。'}
            />
          )}
          {!!current?.hasCredentials && (
            <SettingsRow label="凭据已配置" hint="留空沿用已保存的凭据。更新时请填写本组全部字段。" />
          )}
          {channelFields[draft.channel].map((field) => (
            <SettingsInput
              key={draft.channel + field.key}
              label={field.label}
              secureTextEntry={field.secret}
              onChangeText={(value) =>
                setCredentials((previous) => ({ ...previous, [field.key]: value }))
              }
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="默认消息去向">
        <SettingsCard>
          {current?.needsRouteReview && (
            <SettingsRow
              label={routeReviewNotice}
              hint="如果群或私聊单独配置了去向，请修改对应的规则。"
            />
          )}
          {catalog.error && (
            <SettingsAction
              label="无法加载 Paseo 资源"
              actionLabel="重新加载"
              onPress={catalog.refresh}
            />
          )}
          <RouteFields
            value={draft.route}
            catalog={catalog.data}
            onChange={(route) => setDraft({ ...draft, route })}
          />
        </SettingsCard>
      </SettingsSection>
      <Rules
        connection={draft}
        catalog={catalog.data}
        update={setDraft}
        saved={Boolean(current)}
        onEditing={setEditingRule}
      />
      <SettingsSection title="连接操作">
        <SettingsCard>
          {!!error && <SettingsRow label={error} />}
          <SettingsAction
            label={editingRule ? '请先应用或取消正在编辑的规则' : '应用连接设置'}
            actionLabel="保存连接"
            disabled={busy || editingRule}
            onPress={() => void submit('save')}
          />
          <SettingsAction
            label="放弃本次修改"
            actionLabel="返回连接列表"
            disabled={busy}
            onPress={close}
          />
          {current &&
            (confirmDelete ? (
              <>
                <SettingsAction
                  label="解除 IM 绑定，已有聊天、工作区和分支会保留。"
                  actionLabel="确认移除"
                  disabled={busy}
                  onPress={() => void submit('remove')}
                />
                <SettingsAction
                  label="保留此连接"
                  actionLabel="取消移除"
                  disabled={busy}
                  onPress={() => setConfirmDelete(false)}
                />
              </>
            ) : (
              <SettingsAction
                label="移除机器人连接"
                actionLabel="移除"
                disabled={busy}
                onPress={() => setConfirmDelete(true)}
              />
            ))}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

function SettingsContent() {
  const list = useRpc(listRpc);
  const state = useResource(
    useCallback(() => list({}), [list]),
    5000,
  );
  const [editing, setEditing] = useState<Connection>();
  const [original, setOriginal] = useState<PublicConnection>();
  function open(bot?: PublicConnection) {
    setOriginal(bot);
    setEditing(bot ?? createConnection());
  }
  function close() {
    setEditing(undefined);
    setOriginal(undefined);
    state.refresh();
  }
  if (editing)
    return (
      <ConnectionEditor
        key={editing.id}
        initial={editing}
        revision={original?.revision}
        current={state.data?.find((bot) => bot.id === editing.id) ?? original}
        close={close}
        onSaved={close}
      />
    );
  return (
    <SettingsSection title="机器人连接">
      <SettingsCard>
        {state.error && (
          <SettingsAction label={state.error} actionLabel="重试" onPress={state.refresh} />
        )}
        {!state.data && !state.error && <SettingsRow label="正在读取连接…" />}
        {state.data?.map((bot) => (
          <SettingsAction
            key={bot.id}
            label={bot.name}
            hint={`${channelLabels[bot.channel]} · ${statuses[bot.status]}`}
            error={bot.needsRouteReview ? routeReviewNotice : undefined}
            actionLabel="编辑"
            onPress={() => open(bot)}
          />
        ))}
        <SettingsAction label="添加 IM 机器人" actionLabel="新建连接" onPress={() => open()} />
      </SettingsCard>
    </SettingsSection>
  );
}

export function ChannelSettings({ host }: PluginSurfaceProps) {
  return <SettingsContent key={host.id} />;
}
