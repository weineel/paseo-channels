import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { openExternalUrl, useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  copyText,
  Icon,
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
import { CredentialFields } from './credentials.tsx';
import { FeedbackSettings } from './feedback.tsx';
import { normalizeConnection, readCredentials } from './form.ts';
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
        actionLabel={ticket ? t('regenerateCode') : t('generateCode')}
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

function ConnectionSection({
  title,
  backLabel,
  onBack,
  busy,
  revealPairing,
  surface,
  children,
}: {
  title: string;
  backLabel: string;
  onBack(): void;
  busy: boolean;
  revealPairing?: boolean;
  surface: PluginSurfaceProps;
  children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (revealPairing) section.current?.scrollIntoView({ block: 'start' });
  }, [revealPairing]);
  if (surface.layout.platform !== 'web') {
    return <SettingsSection title={title}>{children}</SettingsSection>;
  }
  const { colors } = surface.theme;
  return (
    <section ref={section} aria-label={title} style={{ marginBottom: 24 }}>
      <header style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <button
          type="button"
          aria-label={backLabel}
          title={backLabel}
          disabled={busy}
          onClick={onBack}
          style={{
            display: 'grid',
            placeItems: 'center',
            width: 32,
            height: 32,
            flexShrink: 0,
            marginInlineStart: -8,
            padding: 0,
            border: 0,
            borderRadius: 6,
            background: 'transparent',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.55 : 1,
          }}
        >
          <Icon name="ArrowLeft" size={16} color={colors.foregroundMuted} />
        </button>
        <h2 style={{ margin: 0, fontSize: 13, fontWeight: 500, color: colors.foregroundMuted }}>
          {title}
        </h2>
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
  current,
  revision,
  initialPairing,
  revealPairing,
  close,
  onSaved,
  surface,
}: {
  initial: Connection;
  current?: PublicConnection;
  revision?: string;
  initialPairing?: PairingResult;
  revealPairing?: boolean;
  close(): void;
  onSaved(created?: PublicConnection, pairing?: PairingResult): void;
  surface: PluginSurfaceProps;
}) {
  const { t, locale } = useSettingsTranslation();
  const [draft, setDraft] = useState<Connection>(initial);
  const [confirmedPrivateDraft, setConfirmedPrivateDraft] = useState<Connection>();
  const [credentials, setCredentials] = useState<Credentials>({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [error, setError] = useState<SettingsError>();
  const [permissionFailed, setPermissionFailed] = useState(false);
  const [pairing, setPairing] = useState(initialPairing);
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
  const platformPrivateAccess = draft.channel === 'feishu' && (!current || current.feishuPrivateAccess === 'platform');
  const defaultChat = draft.route?.kind === 'agent' && draft.route.agentId ? draft.route : undefined;
  const canPair = draft.enabled && (current
    ? current.enabled && current.hasCredentials
    : Boolean(draft.name.trim()) && channelFields[draft.channel].every(({ key }) => credentials[key]?.trim()));
  const pairingHint = !draft.enabled || (current && !canPair)
    ? t('pairAfterSave')
    : current ? t('pairOwnerHint') : t('pairOnCreateHint');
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
    if (busyRef.current || (action === 'pair' && (!canPair || editingRule || confirmDelete))) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (action === 'remove') {
        if (!revision) return;
        await remove({ id: initial.id, expectedRevision: revision });
        onSaved();
        return;
      }
      if (action === 'pair' && current) {
        setPairing(undefined);
        setPairing(await requestPairing(current.id));
        return;
      }
      const saved = await saveDraft();
      if (action === 'pair') {
        if (!saved) throw new SettingsError((t) => t('connectionChanged'));
        onSaved(saved, await requestPairing(saved.id));
      } else {
        onSaved(revision ? undefined : saved);
      }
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

  const fields = (
    <>
      <ConnectionSection
        title={current ? current.name : t('newBotConnection')}
        backLabel={t('returnToList')}
        onBack={close}
        busy={busy}
        revealPairing={revealPairing}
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
            hint={current ? t(statusMessages[current.status]) : undefined}
            error={current && connectionErrorText(current, t)}
            value={draft.enabled}
            onValueChange={(enabled) => setDraft({ ...draft, enabled })}
          />
          {!!current?.lastUnconfirmed && (
            <SettingsRow
              label={t('replyUnconfirmed')}
              hint={t('replyUnconfirmedHint', {
                time: new Date(current.lastUnconfirmed).toLocaleString(locale),
              })}
            />
          )}
          <CredentialFields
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
          <Pairing
            bot={current}
            hint={pairingHint}
            disabled={busy || editingRule || confirmDelete || !canPair}
            result={pairing}
            onGenerate={() => void submit('pair')}
          />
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
      {surface.layout.platform === 'web' ? <div>{fields}</div> : fields}
      <ConnectionActions
        surface={surface}
        busy={busy}
        editingRule={editingRule}
        existing={Boolean(current)}
        confirmingRemoval={confirmDelete}
        setConfirmingRemoval={setConfirmDelete}
        error={error?.translate(t)}
        onBack={close}
        onSave={() => void submit('save')}
        onRemove={() => void submit('remove')}
      />
    </>
  );
}

function SettingsContent({ surface }: { surface: PluginSurfaceProps }) {
  const { t } = useSettingsTranslation();
  const list = useRpc(listRpc);
  const state = useResource(
    useCallback(() => list({}), [list]),
    5000,
  );
  const [editing, setEditing] = useState<{
    initial: Connection;
    original?: PublicConnection;
    pairing?: PairingResult;
    revealPairing?: boolean;
  }>();
  function open(bot?: PublicConnection) {
    setEditing({ initial: bot ?? createConnection(), original: bot });
  }
  function close() {
    setEditing(undefined);
    state.refresh();
  }
  if (editing) {
    const { initial, original, pairing, revealPairing } = editing;
    return (
      <ConnectionEditor
        key={`${initial.id}:${original ? 'saved' : 'draft'}`}
        initial={initial}
        revision={original?.revision}
        current={original && (state.data?.find((bot) => bot.id === initial.id) ?? original)}
        initialPairing={pairing}
        revealPairing={revealPairing}
        close={close}
        onSaved={(created, pairing) => {
          if (created) {
            setEditing({ initial: created, original: created, pairing, revealPairing: true });
            state.refresh();
          } else {
            close();
          }
        }}
        surface={surface}
      />
    );
  }
  return (
    <SettingsSection title={t('botConnections')}>
      <SettingsCard>
        {state.error && (
          <SettingsAction label={t('resourceFailed')} actionLabel={t('retry')} onPress={state.refresh} />
        )}
        {!state.data && !state.error && <SettingsRow label={t('loadingConnections')} />}
        {state.data?.map((bot) => (
          <SettingsAction
            key={bot.id}
            label={bot.name}
            hint={[t(bot.channel), t(statusMessages[bot.status]), connectionErrorText(bot, t)].filter(Boolean).join(' · ')}
            error={bot.needsRouteReview ? t('reviewDestination') : undefined}
            actionLabel={t('edit')}
            onPress={() => open(bot)}
          />
        ))}
        <SettingsAction label={t('addBot')} actionLabel={t('newConnection')} onPress={() => open()} />
      </SettingsCard>
    </SettingsSection>
  );
}

export function ChannelSettings(surface: PluginSurfaceProps) {
  return <SettingsContent key={surface.host.id} surface={surface} />;
}
