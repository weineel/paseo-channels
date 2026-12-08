import { useCallback } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import {
  SettingsAction,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
  SettingsSwitch,
} from '@getpaseo/plugin/client/ui';
import type { Catalog, Launch, Route } from '../shared/model.ts';
import { branchesRpc, optionsRpc } from '../shared/rpc.ts';
import { newLaunch, newRoute } from './form.ts';
import { useResource } from './resources.ts';

type Choice = { id: string; name: string };

export function Picker({
  label,
  value,
  choices,
  onChange,
  placeholder = '请选择',
  disabled,
}: {
  label: string;
  value: string;
  choices?: Choice[];
  onChange(value: string): void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const options = [
    { label: placeholder, value: '' },
    ...(choices ?? []).map(({ name, id }) => ({ label: name || id, value: id })),
  ];
  if (value && !choices?.some((choice) => choice.id === value)) {
    options.push({ label: choices ? `${value}（当前列表中不可用）` : value, value });
  }
  return (
    <SettingsSelect
      label={label}
      value={value}
      options={options}
      onValueChange={onChange}
      disabled={disabled || !choices}
    />
  );
}

function ProviderFields({
  launch,
  set,
  workspaceId,
  projectId,
}: {
  launch: Extract<Launch, { kind: 'provider' }>;
  set(value: Launch): void;
  workspaceId?: string;
  projectId?: string;
}) {
  const getOptions = useRpc(optionsRpc);
  const provider = launch.provider;
  const load = useCallback(
    () => getOptions({ provider, workspaceId, projectId }),
    [getOptions, provider, workspaceId, projectId],
  );
  const state = useResource(provider ? load : null);
  const model = state.data?.models.find((item) => item.id === launch.model);
  return (
    <>
      {state.error && (
        <SettingsAction label="加载模型和模式失败" actionLabel="重试" onPress={state.refresh} />
      )}
      <Picker
        label="模型"
        choices={state.data?.models}
        value={launch.model}
        disabled={!state.data}
        placeholder={!provider ? '先选择 Provider' : state.data ? '请选择模型' : '正在读取…'}
        onChange={(model) => set({ ...launch, model, thinking: undefined })}
      />
      {!!model?.thinking.length && (
        <Picker
          label="思考强度"
          choices={model.thinking}
          value={launch.thinking ?? ''}
          onChange={(thinking) => set({ ...launch, thinking: thinking || undefined })}
        />
      )}
      {!!state.data?.modes.length && (
        <Picker
          label="运行模式"
          choices={state.data.modes}
          value={launch.mode ?? ''}
          placeholder="Provider 默认"
          onChange={(mode) => set({ ...launch, mode: mode || undefined })}
        />
      )}
      <SettingsInput
        label="系统提示词"
        placeholder="可选"
        initialValue={launch.systemPrompt}
        onChangeText={(text) => set({ ...launch, systemPrompt: text || undefined })}
      />
    </>
  );
}

function LaunchFields({
  launch,
  set,
  catalog,
  workspaceId,
  projectId,
}: {
  launch: Launch;
  set(value: Launch): void;
  catalog?: Catalog;
  workspaceId?: string;
  projectId?: string;
}) {
  const profile =
    launch.kind === 'profile' && catalog?.profiles.find((item) => item.id === launch.profileId);
  return (
    <>
      <SettingsSelect
        label="创建 agent 的方式"
        value={launch.kind}
        options={[
          { value: 'provider', label: 'Provider' },
          { value: 'profile', label: 'Agent profile' },
        ]}
        onValueChange={(kind) =>
          set(kind === 'provider' ? newLaunch() : { kind: 'profile', profileId: '' })
        }
      />
      {launch.kind === 'profile' ? (
        <>
          <Picker
            label="Agent profile"
            value={launch.profileId}
            choices={catalog?.profiles}
            onChange={(profileId) => set({ ...launch, profileId })}
          />
          {profile && <SettingsRow label={profile.name} hint={profile.summary} />}
        </>
      ) : (
        <>
          <Picker
            label="Provider"
            choices={catalog?.providers}
            value={launch.provider}
            onChange={(provider) =>
              set({ kind: 'provider', provider, model: '', systemPrompt: launch.systemPrompt })
            }
          />
          <ProviderFields launch={launch} set={set} workspaceId={workspaceId} projectId={projectId} />
        </>
      )}
    </>
  );
}

function BranchField({
  route,
  set,
}: {
  route: Extract<Route, { kind: 'project' }>;
  set(value: Route): void;
}) {
  const branches = useRpc(branchesRpc);
  const projectId = route.projectId;
  const load = useCallback(() => branches({ projectId }), [branches, projectId]);
  const worktree = route.baseBranch !== undefined;
  const state = useResource(worktree && projectId ? load : null);
  return (
    <>
      <SettingsSwitch
        label="创建独立 Git worktree"
        value={worktree}
        hint={worktree ? '新会话有独立的检出目录和分支。' : '该项目的会话使用同一份磁盘文件。'}
        onValueChange={(checked) => set({ ...route, baseBranch: checked ? '' : undefined })}
      />
      {worktree && (
        <>
          {state.error && (
            <SettingsAction label="加载基准分支失败" actionLabel="重试" onPress={state.refresh} />
          )}
          <Picker
            label="基准分支"
            value={route.baseBranch ?? ''}
            choices={state.data?.map((id) => ({ id, name: id }))}
            disabled={!state.data}
            onChange={(baseBranch) => set({ ...route, baseBranch })}
          />
        </>
      )}
    </>
  );
}

export function RouteFields({
  value,
  onChange,
  catalog,
  emptyLabel = '暂不转发',
  required = false,
}: {
  value?: Route;
  onChange(route?: Route): void;
  catalog?: Catalog;
  emptyLabel?: string;
  required?: boolean;
}) {
  const agent = value?.kind === 'agent' && catalog?.agents.find((item) => item.id === value.agentId);
  return (
    <>
      <SettingsSelect
        label="消息去向"
        value={value?.kind ?? ''}
        options={[
          ...(required ? [] : [{ value: '', label: emptyLabel }]),
          { value: 'agent', label: '已有 Paseo 聊天' },
          { value: 'workspace', label: '已有工作区' },
          { value: 'project', label: '项目 · 自动创建工作区' },
        ]}
        onValueChange={(kind) => onChange(kind ? newRoute(kind as Route['kind']) : undefined)}
      />
      {value?.kind === 'agent' && (
        <>
          <Picker
            label="Paseo 聊天"
            value={value.agentId}
            choices={catalog?.agents}
            onChange={(agentId) => onChange({ ...value, agentId })}
          />
          {agent && <SettingsRow label={agent.workspace || '工作区信息未提供'} hint={agent.summary} />}
          <SettingsSwitch
            label="允许多个 IM 会话共享"
            hint="开启后，agent 可在回答中引用其他会话的历史。"
            value={value.share}
            onValueChange={(share) => onChange({ ...value, share })}
          />
        </>
      )}
      {value?.kind === 'workspace' && (
        <>
          <Picker
            label="工作区"
            choices={catalog?.workspaces}
            value={value.workspaceId}
            onChange={(workspaceId) => onChange({ ...value, workspaceId })}
          />
          <LaunchFields
            launch={value.launch}
            catalog={catalog}
            set={(launch) => onChange({ ...value, launch })}
            workspaceId={value.workspaceId}
          />
        </>
      )}
      {value?.kind === 'project' && (
        <>
          <Picker
            label="项目"
            choices={catalog?.projects}
            value={value.projectId}
            onChange={(projectId) => onChange({ ...value, projectId, baseBranch: undefined })}
          />
          {catalog?.projects.find((item) => item.id === value.projectId)?.git && (
            <BranchField route={value} set={onChange} />
          )}
          <LaunchFields
            launch={value.launch}
            catalog={catalog}
            set={(launch) => onChange({ ...value, launch })}
            projectId={value.projectId}
          />
        </>
      )}
    </>
  );
}
