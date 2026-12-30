import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Keyboard, View } from 'react-native';
import { openExternalUrl, useRpc, type PluginSurfaceProps, type PluginTab, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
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
import { channelFields } from '../shared/channel-fields.ts';
import type { Channel, Credentials } from '../shared/channel.ts';
import { feishuPermissionUrl } from '../shared/feishu-permissions.ts';
import type { Catalog, Connection, Options, PublicConnection, Route } from '../shared/model.ts';
import {
  branchesRpc,
  catalogRpc,
  feishuPermissionRpc,
  listRpc,
  optionsRpc,
  ownerNameRpc,
  pairRpc,
  removeRpc,
  saveRpc,
} from '../shared/rpc.ts';
import { ConnectionActions } from './connection-actions.tsx';
import { ConnectionLayout } from './connection-layout.tsx';
import { CreateBot } from './create-bot.tsx';
import { CredentialFields } from './credentials.tsx';
import { FeedbackSettings } from './feedback.tsx';
import { connectionChanged, normalizeConnection, readCredentials } from './form.ts';
import { SettingsError, useSettingsTranslation, type SettingsTranslator } from './i18n.ts';
import { useResource } from './resources.ts';
import { RouteFields } from './routes.tsx';
import { Rules } from './rules.tsx';

const statusMessages = {
  disabled: 'statusDisabled',
  connecting: 'statusConnecting',
  online: 'statusOnline',
  error: 'statusError',
} as const;
const connectionErrorMessages = {
  sdk: 'connectionSdkError',
  identity: 'connectionIdentityError',
  socket: 'connectionSocketError',
  polling: 'connectionPollingError',
  messages: 'connectionMessagesError',
  startup: 'connectionStartupError',
} as const;
const channels = Object.keys(channelFields) as Channel[];

function connectionErrorText(bot: PublicConnection, t: SettingsTranslator) {
  if (bot.status !== 'error' || !bot.connectionError) return undefined;
  const { stage, codes } = bot.connectionError;
  const description = t(connectionErrorMessages[stage], { channel: t(bot.channel) });
  return codes.length
    ? `${description} ${t('connectionErrorCodes', { codes: codes.join(', ') })}`
    : description;
}

function createConnection(): Connection {
  // A local form identifier, independent of the platform's bot identity.
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `connection-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return { id, channel: 'feishu', name: '', enabled: true, groups: [], dmOverrides: [] };
}

function copyConnection(source: Connection, name: string): Connection {
  return {
    ...createConnection(),
    channel: source.channel,
    name,
    enabled: false,
    progressEnabled: source.progressEnabled,
    answerPlacement: source.answerPlacement,
    progressDetail: source.progressDetail,
    receiptFeedback: source.receiptFeedback,
    receiptEmoji: source.receiptEmoji,
    removeStartReceipt: source.removeStartReceipt,
    completionReaction: source.completionReaction,
    feishuAttachments: source.feishuAttachments,
  };
}

type OptionsRequest = { provider: string; workspaceId?: string; projectId?: string };

async function validateRoute(
  route: Route,
  catalog: Catalog | undefined,
  options: (input: OptionsRequest) => Promise<Options>,
  branches: (input: { projectId: string }) => Promise<string[]>,
) {
  if (!catalog) throw new SettingsError((t) => t('catalogNotReady'));
  if (route.kind === 'agent') {
    if (!catalog.agents.some((agent) => agent.id === route.agentId))
      throw new SettingsError((t) => t('chooseAvailableChat'));
    return;
  }
  if (
    route.kind === 'workspace' &&
    !catalog.workspaces.some((workspace) => workspace.id === route.workspaceId)
  ) {
    throw new SettingsError((t) => t('chooseAvailableWorkspace'));
  }
  if (route.kind === 'project') {
    const project = catalog.projects.find((project) => project.id === route.projectId);
    if (!project) throw new SettingsError((t) => t('chooseAvailableProject'));
    if (
      route.baseBranch !== undefined &&
      (!project.git || !(await branches({ projectId: project.id })).includes(route.baseBranch))
    ) {
      throw new SettingsError((t) => t('chooseAvailableBranch'));
    }
  }
  const launch = route.launch;
  if (launch.kind === 'profile') {
    if (!catalog.profiles.some((profile) => profile.id === launch.profileId))
      throw new SettingsError((t) => t('chooseAvailableProfile'));
    return;
  }
  if (!catalog.providers.some((provider) => provider.id === launch.provider))
    throw new SettingsError((t) => t('chooseAvailableProvider'));
  const source =
    route.kind === 'workspace' ? { workspaceId: route.workspaceId } : { projectId: route.projectId };
  const available = await options({ provider: launch.provider, ...source });
  const model = available.models.find((item) => item.id === launch.model);
  if (!model) throw new SettingsError((t) => t('chooseAvailableModel'));
  if (
    (model.thinking.length || launch.thinking) &&
    !model.thinking.some((item) => item.id === launch.thinking)
  ) {
    throw new SettingsError((t) => t('chooseThinkingEffort'));
  }
  if (launch.mode && !available.modes.some((item) => item.id === launch.mode))
    throw new SettingsError((t) => t('chooseAvailableMode'));
}

type PairingResult = {
  ticket?: { code: string; expiresAt: number };
  error?: 'pairingFailed';
};

function Pairing({
  bot,
  hint,
  disabled,
  result,
  onGenerate,
}: {
  bot?: PublicConnection;
  hint: string;
  disabled: boolean;
  result?: PairingResult;
  onGenerate(): void;
}) {
  const { t, locale } = useSettingsTranslation();
  const [copyFailed, setCopyFailed] = useState(false);
  const getOwnerName = useRpc(ownerNameRpc);
  const lookupId = bot?.channel === 'feishu' && bot.status === 'online' && bot.owner ? bot.id : undefined;
  const loadOwnerName = useCallback(() => getOwnerName({ id: lookupId! }), [getOwnerName, lookupId]);
  const owner = useResource(lookupId ? loadOwnerName : null).data?.owner;
  const ticket = result?.ticket;
  const error = ticket && copyFailed ? 'copyCodeFailed' : result?.error;
  if (bot?.owner) {
    const hint = owner?.id === bot.owner ? `${owner.name} · ${bot.owner}` : bot.owner;
    return <SettingsRow label={t('pairedOwner')} hint={hint} />;
  }
  return (
    <>
      <SettingsAction
        label={t('pairOwner')}
        hint={hint}
        actionLabel={bot ? t(ticket ? 'regenerateCode' : 'generateCode') : t('saveAndGenerateCode')}
        disabled={disabled}
        onPress={() => {
          setCopyFailed(false);
          onGenerate();
        }}
      />
      {ticket && (
        <SettingsAction
          label={ticket.code}
          hint={t('pairingCodeExpiry', { time: new Date(ticket.expiresAt).toLocaleTimeString(locale) })}
          actionLabel={t('copyCode')}
          onPress={() => void copyText(ticket.code).then(() => setCopyFailed(false), () => setCopyFailed(true))}
        />
      )}
      {error && <SettingsRow label={t(error)} />}
    </>
  );
}

type RevealConnection = 'header' | 'pairing';

function ConnectionSection({
  title,
  status,
  reveal,
  surface,
  children,
}: {
  title: string;
  status?: string;
  reveal?: RevealConnection;
  surface: PluginSurfaceProps;
  children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!reveal || !section.current) return;
    section.current.scrollIntoView({ block: 'start' });
    if (reveal === 'pairing') {
      section.current.querySelector('.paseo-channels-pairing')?.scrollIntoView({ block: 'nearest' });
    }
  }, [reveal]);
  if (surface.layout.platform !== 'web') {
    return (
      <SettingsSection title={title}>
        {status && <SettingsRow label={status} />}
        {children}
      </SettingsSection>
    );
  }
  const { colors } = surface.theme;
  return (
    <section ref={section} aria-label={title} style={{ marginBottom: 24 }}>
      <header style={{ marginBottom: 12, overflowWrap: 'anywhere' }}>
        <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, color: colors.foreground }}>
          {title}
        </h2>
        {status && <div style={{ marginTop: 4, fontSize: 13, color: colors.foregroundMuted }}>{status}</div>}
      </header>
      {children}
    </section>
  );
}

function destinationName(route: Route | undefined, catalog: Catalog | undefined, t: SettingsTranslator) {
  if (!route) return t('noForwarding');
  if (route.kind === 'agent')
    return catalog?.agents.find(({ id }) => id === route.agentId)?.name || route.agentId || t('choose');
  if (route.kind === 'workspace')
    return catalog?.workspaces.find(({ id }) => id === route.workspaceId)?.name || route.workspaceId || t('choose');
  return catalog?.projects.find(({ id }) => id === route.projectId)?.name || route.projectId || t('choose');
}

function ConnectionEditor({
  initial,
  copied,
  current,
  revision,
  initialPairing,
  reveal,
  busy,
  setBusy,
  onCancel,
  onSaved,
  onRemoved,
  onDirtyChange,
  surface,
}: {
  initial: Connection;
  copied: boolean;
  current?: PublicConnection;
  revision?: string;
  initialPairing?: Promise<PairingResult>;
  reveal?: RevealConnection;
  busy: boolean;
  setBusy(busy: boolean): void;
  onCancel(): void;
  onSaved(saved: PublicConnection, pairing?: Promise<PairingResult>): void;
  onRemoved(): void;
  onDirtyChange(dirty: boolean): void;
  surface: PluginSurfaceProps;
}) {
  const { t, locale } = useSettingsTranslation();
  const [draft, setDraft] = useState<Connection>(initial);
  const [confirmedPrivateDraft, setConfirmedPrivateDraft] = useState<Connection>();
  const [fillVersion, setFillVersion] = useState(0);
  const [credentials, setCredentials] = useState<Credentials>({});
  const busyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [ruleChanged, setRuleChanged] = useState(false);
  const [error, setError] = useState<SettingsError>();
  const [permissionFailed, setPermissionFailed] = useState(false);
  const [pairing, setPairing] = useState<PairingResult>();
  const [waitingForPairing, setWaitingForPairing] = useState(Boolean(initialPairing));
  const save = useRpc(saveRpc),
    remove = useRpc(removeRpc),
    pair = useRpc(pairRpc),
    getCatalog = useRpc(catalogRpc);
  const getOptions = useRpc(optionsRpc),
    getBranches = useRpc(branchesRpc);
  const getFeishuPermissionUrl = useRpc(feishuPermissionRpc);
  const catalog = useResource(useCallback(() => getCatalog({}), [getCatalog]));
  const appId = credentials.appId?.trim();
  const canRequestPermissions = Boolean(appId || current?.hasCredentials);
  const needsPrivateAccessReview = current?.channel === 'feishu' && !!current.owner && !current.feishuPrivateAccess;
  const privateAccessConfirmed = needsPrivateAccessReview && confirmedPrivateDraft === draft;
  const changed = copied || privateAccessConfirmed || connectionChanged(initial, draft, credentials);
  const dirty = changed || ruleChanged;
  useLayoutEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const platformPrivateAccess = draft.channel === 'feishu' && (!current || current.feishuPrivateAccess === 'platform');
  const defaultChat = draft.route?.kind === 'agent' && draft.route.agentId ? draft.route : undefined;
  const canPair = current
    ? current.enabled && current.hasCredentials
    : draft.enabled && Boolean(draft.name.trim()) && channelFields[draft.channel].every(({ key }) => credentials[key]?.trim());
  const pairUnavailable = !canPair || confirmDelete || waitingForPairing || (!current && editingRule);
  const pairNeedsSave = current ? !canPair : !draft.enabled;
  const pairingHint = t(waitingForPairing ? 'pairingInProgress'
    : pairNeedsSave ? 'pairAfterSave' : current ? 'pairOwnerHint' : 'pairOnCreateHint');
  useEffect(() => {
    if (!initialPairing) return;
    let active = true;
    void initialPairing.then((result) => {
      if (active) {
        setPairing(result);
        setWaitingForPairing(false);
      }
    });
    return () => { active = false; };
  }, [initialPairing]);
  useEffect(() => {
    const ticket = pairing?.ticket;
    if (!ticket) return;
    const timer = setTimeout(() => setPairing(undefined), Math.max(0, ticket.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing]);

  async function saveDraft() {
    const connection = normalizeConnection(draft);
    if (privateAccessConfirmed) connection.feishuPrivateAccess = 'platform';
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
    const saved = await save({
      connection,
      expectedRevision: revision ?? null,
      ...(replacement ? { credentials: replacement } : {}),
    });
    setCredentials({});
    return saved.connection;
  }

  async function requestPairing(id: string): Promise<PairingResult> {
    try {
      return { ticket: await pair({ id }) };
    } catch {
      return { error: 'pairingFailed' };
    }
  }

  async function requestFeishuPermissions() {
    setPermissionFailed(false);
    try {
      if (appId) {
        await openExternalUrl(feishuPermissionUrl(appId));
      } else if (current?.hasCredentials) {
        const { url } = await getFeishuPermissionUrl({ id: current.id });
        await openExternalUrl(url);
      }
    } catch {
      setPermissionFailed(true);
    }
  }

  async function submit(action: 'save' | 'remove' | 'pair') {
    if (busyRef.current || waitingForPairing) return;
    if (action === 'save' && (!changed || editingRule || confirmDelete)) return;
    if (action === 'pair' && pairUnavailable) return;
    if (surface.layout.platform !== 'web') Keyboard.dismiss();
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (action === 'remove') {
        if (!revision) return;
        await remove({ id: initial.id, expectedRevision: revision });
        onRemoved();
        return;
      }
      if (action === 'pair' && current) {
        setPairing(undefined);
        setPairing(await requestPairing(current.id));
        return;
      }
      const saved = await saveDraft();
      if (!saved) throw new SettingsError((t) => t('connectionChanged'));
      onSaved(saved, action === 'pair' ? requestPairing(saved.id) : undefined);
    } catch (reason) {
      if (reason instanceof SettingsError) {
        setError(reason);
      } else if (reason instanceof Error && reason.message.includes('连接已更新')) {
        setError(new SettingsError((t) => t('connectionChanged')));
      } else {
        setError(new SettingsError((t) => t(action === 'remove' ? 'actionFailed' : 'saveFailed')));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const pairingControls = (
    <Pairing
      bot={current}
      hint={pairingHint}
      disabled={busy || pairUnavailable}
      result={pairing}
      onGenerate={() => void submit('pair')}
    />
  );
  const fields = (
    <>
      <ConnectionSection
        title={current ? current.name : t('newBotConnection')}
        status={current && `${t(current.channel)} · ${t(statusMessages[current.status])}`}
        reveal={reveal}
        surface={surface}
      >
        <SettingsCard>
          <SettingsSelect
            label={t('channel')}
            options={channels.map((value) => ({ value, label: t(value) }))}
            value={draft.channel}
            disabled={Boolean(current)}
            onValueChange={(channel) => {
              setCredentials({});
              setPermissionFailed(false);
              setDraft({ ...draft, channel });
            }}
          />
          <SettingsInput
            label={t('connectionName')}
            initialValue={draft.name}
            placeholder={t('connectionNameExample')}
            onChangeText={(name) => setDraft((value) => ({ ...value, name }))}
          />
          <SettingsSwitch
            label={t('enableConnection')}
            error={current && connectionErrorText(current, t)}
            value={draft.enabled}
            onValueChange={(enabled) => setDraft({ ...draft, enabled })}
          />
          {draft.channel === 'feishu' && (
            <SettingsSwitch
              label={t('feishuAttachments')}
              hint={t('feishuAttachmentsHint')}
              value={draft.feishuAttachments ?? true}
              onValueChange={(feishuAttachments) => setDraft({ ...draft, feishuAttachments })}
            />
          )}
          {current?.status === 'online' && current.dispatchBlocked && (
            <SettingsRow label={t('dispatchBlocked')} error={t('dispatchBlockedHint', { channel: t(current.channel) })} />
          )}
          {!!current?.lastUnconfirmed && (
            <SettingsRow
              label={t('replyUnconfirmed')}
              hint={t('replyUnconfirmedHint', {
                time: new Date(current.lastUnconfirmed).toLocaleString(locale),
              })}
            />
          )}
          {!current && (
            <CreateBot
              key={draft.channel}
              channel={draft.channel}
              busy={busy}
              name={draft.name}
              onFill={values => {
                setCredentials(values);
                setFillVersion(version => version + 1);
                setPermissionFailed(false);
              }}
              hasInput={Object.values(credentials).some(Boolean)}
              web={surface.layout.platform === 'web'}
              colors={surface.theme.colors}
            />
          )}
          <CredentialFields
            key={fillVersion}
            values={credentials}
            channel={draft.channel}
            configured={Boolean(current?.hasCredentials)}
            onChange={(key, value) => {
              setConfirmedPrivateDraft(undefined);
              if (key === 'appId') setPermissionFailed(false);
              setCredentials((previous) => ({ ...previous, [key]: value }));
            }}
            surface={surface}
          />
          {draft.channel === 'feishu' && (
            <SettingsAction
              label={t('feishuPermissions')}
              hint={t(canRequestPermissions ? 'feishuPermissionsHint' : 'feishuPermissionsAppId')}
              actionLabel={t('requestFeishuPermissions')}
              error={permissionFailed ? t('feishuPermissionsFailed') : undefined}
              disabled={busy || !canRequestPermissions}
              onPress={() => void requestFeishuPermissions()}
            />
          )}
          {reveal === 'pairing' && canPair && !current?.owner && surface.layout.platform === 'web' ? (
            <div className="paseo-channels-pairing">{pairingControls}</div>
          ) : pairingControls}
        </SettingsCard>
      </ConnectionSection>
      <FeedbackSettings
        connection={draft}
        surface={surface}
        onChange={(patch) => setDraft((previous) => ({ ...previous, ...patch }))}
      />
      <SettingsSection title={t('defaultDestination')}>
        <SettingsCard>
          {current?.needsRouteReview && (
            <SettingsRow
              label={t('reviewDestination')}
              hint={t('reviewDestinationHint')}
            />
          )}
          {catalog.error && (
            <SettingsAction
              label={t('catalogFailed')}
              actionLabel={t('reload')}
              onPress={catalog.refresh}
            />
          )}
          <RouteFields
            surface={surface}
            value={draft.route}
            catalog={catalog.data}
            onChange={(route) => setDraft({ ...draft, route })}
          />
          {platformPrivateAccess && defaultChat && (
            <SettingsRow
              label={t('defaultDirectChatHistoryWarning')}
              hint={defaultChat.share ? undefined : t('defaultDirectChatExclusiveHint')}
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <Rules
        surface={surface}
        connection={draft}
        catalog={catalog.data}
        update={setDraft}
        saved={Boolean(current)}
        owner={current?.owner}
        onEditing={setEditingRule}
        onDraftChange={setRuleChanged}
      />
      {needsPrivateAccessReview && !editingRule && (
        <SettingsSection title={t('feishuPrivateAccess')}>
          <SettingsCard>
            <SettingsRow label={t('defaultDestination')} hint={destinationName(draft.route, catalog.data, t)} />
            {defaultChat && !defaultChat.share && <SettingsRow label={t('defaultDirectChatExclusiveHint')} />}
            {draft.dmOverrides.map(({ senderId, route }, index) => (
              <SettingsRow key={index} label={senderId} hint={destinationName(route, catalog.data, t)} />
            ))}
            {!draft.dmOverrides.length && <SettingsRow label={t('noPersonalDestinations')} />}
            <SettingsAction
              label={t(privateAccessConfirmed ? 'privateAccessConfirmed' : 'reviewPrivateAccess')}
              hint={t(privateAccessConfirmed ? 'privateAccessPendingSave' : 'reviewPrivateAccessHint')}
              actionLabel={privateAccessConfirmed ? t('undoPrivateAccessConfirmation') : t('confirmPrivateAccess')}
              disabled={busy || confirmDelete}
              onPress={() => setConfirmedPrivateDraft(privateAccessConfirmed ? undefined : draft)}
            />
          </SettingsCard>
        </SettingsSection>
      )}
    </>
  );

  return (
    <>
      {surface.layout.platform === 'web' ? (
        <fieldset disabled={busy} inert={busy} style={{ minWidth: 0, padding: 0, margin: 0, border: 0 }}>
          {fields}
        </fieldset>
      ) : (
        <View
          pointerEvents={busy ? 'none' : 'auto'}
          accessibilityElementsHidden={busy}
          importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'}
        >
          {fields}
        </View>
      )}
      <ConnectionActions
        surface={surface}
        busy={busy || waitingForPairing}
        editingRule={editingRule}
        existing={Boolean(current)}
        changed={changed}
        dirty={dirty}
        confirmingRemoval={confirmDelete}
        setConfirmingRemoval={setConfirmDelete}
        error={error?.translate(t)}
        onCancel={onCancel}
        onSave={() => void submit('save')}
        onRemove={() => void submit('remove')}
      />
    </>
  );
}

type Editing = (
  | { kind: 'new'; connection: Connection; previousId?: string; copied?: true }
  | { kind: 'existing'; connection: PublicConnection; pairing?: Promise<PairingResult> }
) & { reveal?: RevealConnection };

type EditorAction = { kind: 'new' } | { kind: 'select' | 'copy'; id: string };

function SettingsContent({ surface, tab }: { surface: PluginSurfaceProps; tab?: PluginTab }) {
  const { t } = useSettingsTranslation();
  const list = useRpc(listRpc);
  const state = useResource(
    useCallback(() => list({}), [list]),
    5000,
    { retainDataOnError: true },
  );
  const [editing, setEditing] = useState<Editing>();
  const [editorVersion, setEditorVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<EditorAction>();
  const original = editing?.kind === 'existing' ? editing.connection : undefined;
  const current = original && (state.data?.find(({ id }) => id === original.id) ?? original);

  const resetEditor = useCallback((next?: Editing) => {
    setEditing(next);
    setEditorVersion((version) => version + 1);
    setDirty(false);
    setPending(undefined);
  }, []);
  useEffect(() => {
    if (!state.data || dirty || busy || editing?.kind === 'new') return;
    const latest = state.data.find(({ id }) => id === original?.id) ?? state.data[0];
    if (latest && (!original || latest.id !== original.id || latest.revision !== original.revision)) {
      resetEditor({ kind: 'existing', connection: latest });
    } else if (!latest && original) {
      resetEditor();
    }
  }, [state.data, dirty, busy, editing, original, resetEditor]);

  const setModified = tab?.setModified;
  useLayoutEffect(() => {
    setModified?.(dirty);
  }, [setModified, dirty]);
  useLayoutEffect(() => () => setModified?.(false), [setModified]);

  function switchEditor(action: EditorAction) {
    const previousId = editing?.kind === 'new' ? editing.previousId : original?.id;
    if (action.kind === 'new') {
      resetEditor({ kind: 'new', connection: createConnection(), previousId, reveal: 'header' });
      return;
    }
    const source = state.data?.find((bot) => bot.id === action.id);
    if (!source) return;
    if (action.kind === 'select') {
      resetEditor({ kind: 'existing', connection: source });
      return;
    }
    const connection = copyConnection(source, t('copiedConnectionName', { name: source.name }));
    resetEditor({ kind: 'new', connection, previousId, copied: true, reveal: 'header' });
  }
  function requestSwitch(action: EditorAction) {
    if (busy || (action.kind === 'select' && action.id === original?.id)) return;
    if (dirty) setPending(action);
    else switchEditor(action);
  }
  function cancel() {
    const previousId = editing?.kind === 'new' ? editing.previousId : original?.id;
    const previous = state.data
      ? state.data.find(({ id }) => id === previousId) ?? state.data[0]
      : current;
    resetEditor(previous ? { kind: 'existing', connection: previous, reveal: editing?.kind === 'new' ? 'header' : undefined } : undefined);
  }
  function saved(connection: PublicConnection, pairing?: Promise<PairingResult>) {
    state.updateData((connections = []) => connections.some(({ id }) => id === connection.id)
      ? connections.map((bot) => bot.id === connection.id ? connection : bot)
      : [...connections, connection]);
    resetEditor({ kind: 'existing', connection, pairing, reveal: editing?.kind === 'new' ? 'pairing' : undefined });
  }
  function removed() {
    state.updateData((connections = []) => connections.filter(({ id }) => id !== original?.id));
    resetEditor();
  }
  return (
    <ConnectionLayout
      surface={surface}
      workspace={Boolean(tab)}
      connections={(state.data ?? []).map((bot) => ({
        value: bot.id,
        label: bot.name,
        avatarUrl: bot.avatarUrl,
        status: [
          t(bot.channel),
          t(statusMessages[bot.status]),
          bot.status === 'online' && bot.dispatchBlocked && t('dispatchBlocked'),
          bot.needsRouteReview && t('reviewDestination'),
        ]
          .filter(Boolean).join(' · '),
        online: bot.status === 'online',
      }))}
      selectedId={original?.id ?? ''}
      disabled={busy}
      resourceStatus={state.error ? 'failed' : state.data ? 'ready' : 'loading'}
      confirmingSwitch={pending !== undefined}
      onRetry={state.refresh}
      onSelect={(id) => requestSwitch({ kind: 'select', id })}
      onCopy={(id) => requestSwitch({ kind: 'copy', id })}
      onNew={() => requestSwitch({ kind: 'new' })}
      onKeepEditing={() => setPending(undefined)}
      onDiscard={() => {
        setPending(undefined);
        if (pending && !busy) switchEditor(pending);
      }}
    >
      {editing ? (
        <ConnectionEditor
          key={editorVersion}
          initial={editing.connection}
          copied={editing.kind === 'new' && !!editing.copied}
          revision={original?.revision}
          current={current}
          initialPairing={editing.kind === 'existing' ? editing.pairing : undefined}
          reveal={editing.reveal}
          busy={busy}
          setBusy={setBusy}
          onCancel={cancel}
          onSaved={saved}
          onRemoved={removed}
          onDirtyChange={setDirty}
          surface={surface}
        />
      ) : state.data?.length === 0 && (
        <SettingsCard><SettingsRow label={t('noConnections')} /></SettingsCard>
      )}
    </ConnectionLayout>
  );
}

export function ChannelSettings(surface: PluginSurfaceProps) {
  return <SettingsContent key={surface.host.id} surface={surface} />;
}

export function ChannelWorkspacePanel(surface: PluginWorkspacePanelProps) {
  return <SettingsContent key={`${surface.host.id}:${surface.tab.id}`} surface={surface} tab={surface.tab} />;
}
