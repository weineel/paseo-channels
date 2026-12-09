import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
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
import type { Catalog, Connection, Options, PublicConnection, Route } from '../shared/model.ts';
import {
  branchesRpc,
  catalogRpc,
  listRpc,
  optionsRpc,
  pairRpc,
  removeRpc,
  saveRpc,
} from '../shared/rpc.ts';
import { ConnectionActions } from './connection-actions.tsx';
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

function Pairing({ bot }: { bot?: PublicConnection }) {
  const { t, locale } = useSettingsTranslation();
  const pair = useRpc(pairRpc);
  const [ticket, setTicket] = useState<{ code: string; expiresAt: number }>();
  const [error, setError] = useState<'pairingFailed' | 'copyCodeFailed'>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!ticket) return;
    const timer = setTimeout(() => setTicket(undefined), Math.max(0, ticket.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [ticket]);
  async function generate() {
    if (!bot) return;
    setPending(true);
    setError(undefined);
    setTicket(undefined);
    try {
      setTicket(await pair({ id: bot.id }));
    } catch {
      setError('pairingFailed');
    } finally {
      setPending(false);
    }
  }
  if (bot?.owner) return <SettingsRow label={t('pairedOwner')} hint={bot.owner} />;
  const canPair = bot?.enabled && bot.hasCredentials;
  return (
    <>
      <SettingsAction
        label={t('pairOwner')}
        hint={t(canPair ? 'pairOwnerHint' : 'pairAfterSave')}
        actionLabel={ticket ? t('regenerateCode') : t('generateCode')}
        disabled={pending || !canPair}
        onPress={() => void generate()}
      />
      {ticket && (
        <SettingsAction
          label={ticket.code}
          hint={t('pairingCodeExpiry', { time: new Date(ticket.expiresAt).toLocaleTimeString(locale) })}
          actionLabel={t('copyCode')}
          onPress={() =>
            void copyText(ticket.code).catch(() => setError('copyCodeFailed'))
          }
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

function ConnectionEditor({
  initial,
  current,
  revision,
  revealPairing,
  close,
  onSaved,
  surface,
}: {
  initial: Connection;
  current?: PublicConnection;
  revision?: string;
  revealPairing?: boolean;
  close(): void;
  onSaved(created?: PublicConnection): void;
  surface: PluginSurfaceProps;
}) {
  const { t, locale } = useSettingsTranslation();
  const [draft, setDraft] = useState<Connection>(initial);
  const [credentials, setCredentials] = useState<Credentials>({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [error, setError] = useState<SettingsError>();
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
    setError(undefined);
    try {
      let created: PublicConnection | undefined;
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
        const saved = await save({
          connection,
          expectedRevision: revision ?? null,
          ...(replacement ? { credentials: replacement } : {}),
        });
        if (!revision) created = saved.connection;
      }
      setCredentials({});
      onSaved(created);
    } catch (reason) {
      if (reason instanceof SettingsError) {
        setError(reason);
      } else if (reason instanceof Error && reason.message.includes('连接已更新')) {
        setError(new SettingsError((t) => t('connectionChanged')));
      } else {
        setError(new SettingsError((t) => t(action === 'save' ? 'saveFailed' : 'actionFailed')));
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
          <Pairing bot={current} />
        </SettingsCard>
      </ConnectionSection>
      <FeedbackSettings
        connection={draft}
        onChange={(patch) => setDraft((previous) => ({ ...previous, ...patch }))}
      />
      <SettingsSection title={t('botCredentials')}>
        <SettingsCard>
          {!!current?.lastUnconfirmed && (
            <SettingsRow
              label={t('replyUnconfirmed')}
              hint={t('replyUnconfirmedHint', {
                time: new Date(current.lastUnconfirmed).toLocaleString(locale),
              })}
            />
          )}
          {!!current?.hasCredentials && (
            <SettingsRow label={t('credentialsConfigured')} hint={t('credentialsConfiguredHint')} />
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
    revealPairing?: boolean;
  }>();
  function open(bot?: PublicConnection, revealPairing?: boolean) {
    setEditing({ initial: bot ?? createConnection(), original: bot, revealPairing });
  }
  function close() {
    setEditing(undefined);
    state.refresh();
  }
  if (editing) {
    const { initial, original, revealPairing } = editing;
    return (
      <ConnectionEditor
        key={`${initial.id}:${original ? 'saved' : 'draft'}`}
        initial={initial}
        revision={original?.revision}
        current={original && (state.data?.find((bot) => bot.id === initial.id) ?? original)}
        revealPairing={revealPairing}
        close={close}
        onSaved={(created) => {
          if (created) {
            open(created, true);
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
