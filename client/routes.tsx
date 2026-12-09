import { useCallback } from 'react';
import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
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
import { useSettingsTranslation } from './i18n.ts';
import { useResource } from './resources.ts';
import { SearchableSelect } from './searchable-select.tsx';

type Choice = { id: string; name: string };

export function Picker({
  surface,
  label,
  value,
  choices,
  onChange,
  placeholder,
  disabled,
}: {
  surface: PluginSurfaceProps;
  label: string;
  value: string;
  choices?: Choice[];
  onChange(value: string): void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const { t } = useSettingsTranslation();
  const options = [
    { label: placeholder ?? t('choose'), value: '' },
    ...(choices ?? []).map(({ name, id }) => ({ label: name || id, value: id })),
  ];
  if (value && !choices?.some((choice) => choice.id === value)) {
    options.push({ label: choices ? t('unavailableChoice', { value }) : value, value });
  }
  return (
    <SearchableSelect
      surface={surface}
      label={label}
      value={value}
      options={options}
      onValueChange={onChange}
      disabled={disabled || !choices}
      searchPlaceholder={t('searchOptions')}
      noResults={t('noMatchingOptions')}
    />
  );
}

function ProviderFields({
  surface,
  launch,
  set,
  workspaceId,
  projectId,
}: {
  surface: PluginSurfaceProps;
  launch: Extract<Launch, { kind: 'provider' }>;
  set(value: Launch): void;
  workspaceId?: string;
  projectId?: string;
}) {
  const { t } = useSettingsTranslation();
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
        <SettingsAction label={t('modelModeLoadFailed')} actionLabel={t('retry')} onPress={state.refresh} />
      )}
      <Picker
        surface={surface}
        label={t('model')}
        choices={state.data?.models}
        value={launch.model}
        disabled={!state.data}
        placeholder={!provider ? t('chooseProviderFirst') : state.data ? t('chooseModel') : t('loading')}
        onChange={(model) => set({ ...launch, model, thinking: undefined })}
      />
      {!!model?.thinking.length && (
        <Picker
          surface={surface}
          label={t('reasoningEffort')}
          choices={model.thinking}
          value={launch.thinking ?? ''}
          onChange={(thinking) => set({ ...launch, thinking: thinking || undefined })}
        />
      )}
      {!!state.data?.modes.length && (
        <Picker
          surface={surface}
          label={t('runMode')}
          choices={state.data.modes}
          value={launch.mode ?? ''}
          placeholder={t('providerDefault')}
          onChange={(mode) => set({ ...launch, mode: mode || undefined })}
        />
      )}
      <SettingsInput
        label={t('systemPrompt')}
        placeholder={t('optional')}
        initialValue={launch.systemPrompt}
        onChangeText={(text) => set({ ...launch, systemPrompt: text || undefined })}
      />
    </>
  );
}

function LaunchFields({
  surface,
  launch,
  set,
  catalog,
  workspaceId,
  projectId,
}: {
  surface: PluginSurfaceProps;
  launch: Launch;
  set(value: Launch): void;
  catalog?: Catalog;
  workspaceId?: string;
  projectId?: string;
}) {
  const { t } = useSettingsTranslation();
  const profile =
    launch.kind === 'profile' && catalog?.profiles.find((item) => item.id === launch.profileId);
  return (
    <>
      <SettingsSelect
        label={t('agentLaunchMethod')}
        value={launch.kind}
        options={[
          { value: 'provider', label: 'Provider' },
          { value: 'profile', label: t('agentProfile') },
        ]}
        onValueChange={(kind) =>
          set(kind === 'provider' ? newLaunch() : { kind: 'profile', profileId: '' })
        }
      />
      {launch.kind === 'profile' ? (
        <>
          <Picker
            surface={surface}
            label={t('agentProfile')}
            value={launch.profileId}
            choices={catalog?.profiles}
            onChange={(profileId) => set({ ...launch, profileId })}
          />
          {profile && <SettingsRow label={profile.name} hint={profile.summary} />}
        </>
      ) : (
        <>
          <Picker
            surface={surface}
            label="Provider"
            choices={catalog?.providers}
            value={launch.provider}
            onChange={(provider) =>
              set({ kind: 'provider', provider, model: '', systemPrompt: launch.systemPrompt })
            }
          />
          <ProviderFields surface={surface} launch={launch} set={set} workspaceId={workspaceId} projectId={projectId} />
        </>
      )}
    </>
  );
}

function BranchField({
  surface,
  route,
  set,
}: {
  surface: PluginSurfaceProps;
  route: Extract<Route, { kind: 'project' }>;
  set(value: Route): void;
}) {
  const { t } = useSettingsTranslation();
  const branches = useRpc(branchesRpc);
  const projectId = route.projectId;
  const load = useCallback(() => branches({ projectId }), [branches, projectId]);
  const worktree = route.baseBranch !== undefined;
  const state = useResource(worktree && projectId ? load : null);
  return (
    <>
      <SettingsSwitch
        label={t('separateWorktree')}
        value={worktree}
        hint={worktree ? t('separateWorktreeHint') : t('sharedCheckoutHint')}
        onValueChange={(checked) => set({ ...route, baseBranch: checked ? '' : undefined })}
      />
      {worktree && (
        <>
          {state.error && (
            <SettingsAction label={t('branchesLoadFailed')} actionLabel={t('retry')} onPress={state.refresh} />
          )}
          <Picker
            surface={surface}
            label={t('baseBranch')}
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
  surface,
  value,
  onChange,
  catalog,
  emptyLabel,
  required = false,
}: {
  surface: PluginSurfaceProps;
  value?: Route;
  onChange(route?: Route): void;
  catalog?: Catalog;
  emptyLabel?: string;
  required?: boolean;
}) {
  const { t } = useSettingsTranslation();
  const agent = value?.kind === 'agent' && catalog?.agents.find((item) => item.id === value.agentId);
  return (
    <>
      <SettingsSelect
        label={t('destination')}
        value={value?.kind ?? ''}
        options={[
          ...(required ? [] : [{ value: '', label: emptyLabel ?? t('noForwarding') }]),
          { value: 'agent', label: t('existingChat') },
          { value: 'workspace', label: t('existingWorkspace') },
          { value: 'project', label: t('projectWithNewWorkspace') },
        ]}
        onValueChange={(kind) => onChange(kind ? newRoute(kind as Route['kind']) : undefined)}
      />
      {value?.kind === 'agent' && (
        <>
          <Picker
            surface={surface}
            label={t('paseoChat')}
            value={value.agentId}
            choices={catalog?.agents}
            onChange={(agentId) => onChange({ ...value, agentId })}
          />
          {agent && <SettingsRow label={agent.workspace || t('workspaceMissing')} hint={agent.summary} />}
          <SettingsSwitch
            label={t('shareAgent')}
            hint={t('shareAgentHint')}
            value={value.share}
            onValueChange={(share) => onChange({ ...value, share })}
          />
        </>
      )}
      {value?.kind === 'workspace' && (
        <>
          <Picker
            surface={surface}
            label={t('workspace')}
            choices={catalog?.workspaces}
            value={value.workspaceId}
            onChange={(workspaceId) => onChange({ ...value, workspaceId })}
          />
          <LaunchFields
            surface={surface}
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
            surface={surface}
            label={t('project')}
            choices={catalog?.projects}
            value={value.projectId}
            onChange={(projectId) => onChange({ ...value, projectId, baseBranch: undefined })}
          />
          {catalog?.projects.find((item) => item.id === value.projectId)?.git && (
            <BranchField surface={surface} route={value} set={onChange} />
          )}
          <LaunchFields
            surface={surface}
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
