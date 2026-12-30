import { setTimeout, setInterval, clearInterval, clearTimeout } from 'node:timers';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ActionError, ArchivedProjectWorkspaceError, CanceledTurnError, PaseoUnavailableError, ReactionRejectedError, RouteReviewError } from './errors.ts';
import { attachmentsDisabled, resourceId, transferAttachments, type AttachmentHost } from './attachments.ts';
import { RunProgress } from './progress.ts';
import { feishuHistoryContext, formatHistory, type HistoryToolResult } from './history-context.ts';
import { credentialIdentity } from '../shared/channel-fields.ts';
import { feishuPermissionUrl as makeFeishuPermissionUrl } from '../shared/feishu-permissions.ts';
import type { Channel, ChannelAdapter, Credentials, ReplyStage, Transport } from '../shared/channel.ts';
import {
  defaultFeishuReceiptEmoji,
  defaultFeishuReceiptFeedback,
  defaultFeedbackSettings,
  type Connection,
  type ConnectionError,
  type PublicConnection,
  type Route,
} from '../shared/model.ts';
import { Store, hostFailureThreshold, type BoundAgent, type Job } from './store.ts';
import type { RunOptions } from './paseo.ts';

interface Host extends AttachmentHost {
  resolve(
    route: Route,
    title: string,
    key: string,
    previous?: BoundAgent,
    assertCurrent?: () => void,
  ): Promise<BoundAgent>;
  run(
    agentId: string,
    messageId: string,
    text: string,
    recovering: boolean,
    options?: RunOptions,
  ): Promise<{ text: string; turnId?: string; permission?: boolean }>;
}
interface Live {
  transport: Transport;
  status: PublicConnection['status'];
  refreshAvatar(): void;
  connectionError?: ConnectionError;
  retry?: ReturnType<typeof setTimeout>;
}
const missingFileInstruction = '只处理可独立完成的部分，不要执行依赖缺失附件的操作，请用户补发。';
const attachmentOnlyPrompt = '用户仅发送了附件。若前文已有明确任务请接续处理，否则询问用户希望如何处理。';
const nameLookupBatchSize = 8;
const dingtalkAvatarAttemptLimit = 5;
type AvatarGroup = { chatId: string; robotCode?: string };

export class Bridge {
  private readingRoot = new Set<number>();
  private live = new Map<string, Live>();
  private active = new Map<string, Promise<void>>();
  private waiting = new Map<number, number>();
  private scan?: Promise<void>;
  private requested = false;
  private stopped = true;
  private interval?: ReturnType<typeof setInterval>;
  constructor(
    private store: Store,
    private host: Host,
    private adapters: Record<Channel, ChannelAdapter>,
  ) {}

  list(): PublicConnection[] {
    return this.store.list({ includeAvatars: true }).map((c) => this.liveConnection(c));
  }
  async ownerName(id: string) {
    const entry = this.live.get(id);
    if (this.stopped || entry?.status !== 'online') return;
    const connection = this.store.list().find((item) => item.id === id);
    if (connection?.channel !== 'feishu' || !connection.owner) return;

    const ownerId = connection.owner;
    const name = (await entry.transport.senderName?.(ownerId).catch(() => undefined))?.trim();
    if (this.stopped || this.live.get(id) !== entry || entry.status !== 'online') return;
    if (name && name !== ownerId) return { id: ownerId, name };
  }
  feishuPermissionUrl(id: string) {
    const connection = this.store.list().find((item) => item.id === id);
    if (connection?.channel !== 'feishu') return '';
    const appId = this.store.credentials(id)?.appId;
    return appId ? makeFeishuPermissionUrl(appId) : '';
  }
  private historyCursorSignature(secret: string, encoded: string) {
    return createHmac('sha256', secret).update(encoded).digest();
  }
  private decodeHistoryCursor(secret: string, cursor: string) {
    const [encoded, signature, rest] = cursor.split('.');
    if (!encoded || !signature || rest !== undefined) return;
    const provided = Buffer.from(signature, 'base64url');
    const expected = this.historyCursorSignature(secret, encoded);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return;
    return Buffer.from(encoded, 'base64url').toString('utf8');
  }
  async readFeishuHistory(
    agentId: string,
    key: string,
    ownsActiveTurn: (job: Job) => Promise<boolean>,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<HistoryToolResult> {
    const outsideTurn: HistoryToolResult = { status: 'outside_turn', messages: [] };
    if (this.stopped || signal?.aborted) return outsideTurn;
    const job = this.store.pendingHistoryJob(agentId, key);
    if (!job?.history) return outsideTurn;
    const { cursorKey } = job.history;
    const live = this.live.get(job.bot);
    const transport = live?.transport;
    if (!transport?.readHistory) return { status: 'unavailable', messages: [] };
    const current = () => !this.stopped && !signal?.aborted && this.live.get(job.bot) === live &&
      this.store.pendingHistoryJob(agentId, key) !== undefined;
    if (!(await ownsActiveTurn(job)) || !current()) return outsideTurn;
    if (!this.store.canReadFeishuHistory(job, agentId)) return { status: 'shared_agent', messages: [] };
    const pageToken = cursor === undefined ? undefined : this.decodeHistoryCursor(cursorKey, cursor);
    if (cursor !== undefined && !pageToken) return { status: 'invalid_page', messages: [] };
    const result = await transport.readHistory(job.message, { pageToken }).catch(() => ({
      status: 'unavailable' as const, messages: [], nextPageToken: undefined,
    }));
    if (!current() || !(await ownsActiveTurn(job)) || !current()) return outsideTurn;
    if (!this.store.canReadFeishuHistory(job, agentId) ||
      (result.messages.length && !this.store.claimFeishuHistory(job, agentId))) {
      return { status: 'shared_agent', messages: [] };
    }
    const encoded = result.nextPageToken && Buffer.from(result.nextPageToken).toString('base64url');
    return {
      ...formatHistory(result),
      ...(encoded && { nextPageToken: `${encoded}.${this.historyCursorSignature(cursorKey, encoded).toString('base64url')}` }),
    };
  }
  async discoveries(id: string, includeConfigured = false) {
    if (this.stopped) return [];
    const observations = this.store.discoveries(id);
    const observed = new Set(observations.map(({ chatId }) => chatId));
    const configured = includeConfigured
      ? this.store.configuredGroupIds(id).filter((chatId) => !observed.has(chatId))
      : [];
    const groups = new Set([...observed, ...configured]);
    const names = new Map<string, string>();
    for (const { chatId, name } of observations) {
      if (name && name !== chatId && !names.has(chatId)) names.set(chatId, name);
    }
    const entry = this.live.get(id);
    const lookup = entry?.transport.chatName?.bind(entry.transport);
    if (entry?.status === 'online' && lookup) {
      const missing = [...groups].filter((chatId) => !names.has(chatId));
      for (let offset = 0; offset < missing.length; offset += nameLookupBatchSize) {
        const batch = missing.slice(offset, offset + nameLookupBatchSize);
        const results = await Promise.all(
          batch.map(async (chatId) => {
            const name = await lookup({ kind: 'group', chatId }).catch(() => undefined);
            return { chatId, name: name?.trim() };
          }),
        );
        if (this.stopped || this.live.get(id) !== entry) return observations;
        for (const { chatId, name } of results) {
          if (!name || name === chatId) continue;
          this.store.fillDiscoveryName(id, chatId, name);
          names.set(chatId, name);
        }
      }
    }
    return [
      ...observations.map((row) => ({ ...row, name: names.get(row.chatId) ?? row.chatId })),
      ...configured.map((chatId) => ({ chatId, name: names.get(chatId) ?? chatId })),
    ];
  }
  async recentSenders(id: string, includeNames = true) {
    if (this.stopped) return [];
    const observations = this.store.recentSenders(id);
    if (!includeNames) return observations;
    const entry = this.live.get(id);
    const lookup = entry?.transport.senderName?.bind(entry.transport);
    if (entry?.status !== 'online' || !lookup) return observations;
    const senders: Array<(typeof observations)[number] & { name?: string }> = [];
    for (let offset = 0; offset < observations.length; offset += nameLookupBatchSize) {
      const batch = observations.slice(offset, offset + nameLookupBatchSize);
      const results = await Promise.all(batch.map(async (row) => {
        const name = (await lookup(row.senderId).catch(() => undefined))?.trim();
        return name && name !== row.senderId ? { ...row, name } : row;
      }));
      if (this.stopped) return [];
      if (this.live.get(id) !== entry) return this.store.recentSenders(id);
      senders.push(...results);
    }
    return senders;
  }
  private liveConnection(c: PublicConnection): PublicConnection {
    const entry = this.live.get(c.id);
    if (!entry) return c;
    return { ...c, status: entry.status, connectionError: entry.connectionError };
  }
  async start() {
    this.stopped = false;
    for (const c of this.store.list()) if (c.enabled) this.connect(c);
    this.interval = setInterval(() => this.wake(), 2000);
    this.wake();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.interval);
    await Promise.all([...this.live.keys()].map((id) => this.disconnect(id)));
    await this.scan;
    await Promise.all(this.active.values());
  }
  async save(c: Connection, credentials: Credentials | undefined, expectedRevision: string | null) {
    const current = this.store.credentials(c.id);
    const { kind, field } = credentialIdentity[c.channel];
    let identity: { remote: string; previous?: string } | undefined;
    if (kind === 'rotating' && current && credentials && current[field] !== credentials[field]) {
      const identify = this.adapters[c.channel].identify;
      if (!identify) throw new Error('当前渠道无法验证新凭据对应的机器人。');
      identity = { remote: await identify(credentials) };
      if (
        !this.store.remoteIdentity(c.id) &&
        this.store.list().find((item) => item.id === c.id)?.owner
      ) {
        identity.previous = await identify(current);
      }
    }
    this.store.save(c, credentials, expectedRevision, identity);
    if (!c.enabled || credentials) await this.disconnect(c.id);
    const latest = this.store.list().find((item) => item.id === c.id);
    if (latest?.enabled && !this.live.has(c.id)) this.connect(latest);
    if (latest?.channel === 'dingtalk' && latest.groups.length) this.live.get(c.id)?.refreshAvatar();
    this.wake();
    if (latest) {
      const avatarUrl = this.store.avatar(latest.id);
      return this.liveConnection({ ...latest, ...(avatarUrl && { avatarUrl }) });
    }
  }
  async remove(id: string, revision: string) {
    this.store.remove(id, revision);
    await this.disconnect(id);
  }
  private async disconnect(id: string) {
    const entry = this.live.get(id);
    if (!entry) return;
    this.live.delete(id);
    clearTimeout(entry.retry);
    await entry.transport.stop().catch(() => {});
  }
  private connect(c: Connection) {
    if (this.stopped || this.live.has(c.id)) return;
    const credentials = this.store.credentials(c.id);
    if (!credentials) return;
    const current = () => this.live.get(c.id) === entry && !this.stopped;
    const dingtalk = c.channel === 'dingtalk';
    const observedAvatarGroups = new Map<string, AvatarGroup>();
    const groupLookupKey = ({ chatId, robotCode }: AvatarGroup) => JSON.stringify([chatId, robotCode ?? credentials.clientId]);
    const nextAvatarGroup = (tried: Set<string>, knownGroupAttempts: number) => {
      // Remembered groups can be stale. Reserve a separate budget for fresh group events.
      if (tried.size - knownGroupAttempts < dingtalkAvatarAttemptLimit) {
        const observations = [...observedAvatarGroups.values()].reverse();
        const observed = observations.find((group) => !tried.has(groupLookupKey(group)));
        if (observed) return observed;
      }
      if (knownGroupAttempts >= dingtalkAvatarAttemptLimit) return;
      const knownIds = [
        ...this.store.discoveries(c.id).map(({ chatId }) => chatId),
        ...this.store.configuredGroupIds(c.id),
      ];
      const chatId = knownIds.find((id) => !observedAvatarGroups.has(id) && !tried.has(groupLookupKey({ chatId: id })));
      return chatId ? { chatId } : undefined;
    };
    const transport = this.adapters[c.channel].create(
      credentials,
      async (m) => {
        if (!current()) return;
        const result = this.store.accept(c.id, m);
        if (dingtalk && transport.avatar && m.kind === 'group' && m.mentioned) {
          const group = { chatId: m.chatId, robotCode: m.replyData?.robotCode };
          const previous = observedAvatarGroups.get(group.chatId);
          if (!previous || groupLookupKey(previous) !== groupLookupKey(group)) {
            observedAvatarGroups.delete(group.chatId);
            observedAvatarGroups.set(group.chatId, group);
            if (observedAvatarGroups.size > dingtalkAvatarAttemptLimit) {
              const oldest = observedAvatarGroups.keys().next().value;
              if (oldest !== undefined) observedAvatarGroups.delete(oldest);
            }
            refreshAvatar();
          }
        }
        if (result === 'paired')
          await transport.reply(m, '配对成功。现在可以在 Paseo 设置页为该连接选择消息去向。');
        if (result === 'queued') this.wake();
      },
      (status, failure) => changed(status, failure),
      (remote) => {
        if (current()) this.store.identify(c.id, c.channel, remote);
      },
      (chatId, sourceId, progressId) =>
        current() ? this.store.progressDetails(c.id, chatId, sourceId, progressId) : undefined,
    );
    let avatarLookup: { tried: Set<string>; knownGroupAttempts: number; running: boolean; complete: boolean } | undefined;
    const refreshAvatar = () => {
      const lookup = transport.avatar?.bind(transport);
      if (!lookup || entry.status !== 'online') return;
      const state = avatarLookup ??= { tried: new Set<string>(), knownGroupAttempts: 0, running: false, complete: false };
      if (state.running || state.complete || (!dingtalk && state.tried.size > 0)) return;
      state.running = true;
      void Promise.resolve().then(async () => {
        const isCurrentLookup = () => current() && avatarLookup === state;
        try {
          while (isCurrentLookup()) {
            const group = dingtalk ? nextAvatarGroup(state.tried, state.knownGroupAttempts) : undefined;
            if (dingtalk && !group) return;
            state.tried.add(group ? groupLookupKey(group) : '');
            if (group && !observedAvatarGroups.has(group.chatId)) state.knownGroupAttempts++;
            const avatar = await Promise.resolve()
              .then(() => isCurrentLookup() ? lookup(group) : undefined)
              .catch(() => undefined);
            if (!isCurrentLookup()) return;
            if (avatar !== undefined && this.store.saveAvatar(c.id, avatar)) {
              state.complete = true;
              return;
            }
            if (!dingtalk) return;
          }
        } finally {
          state.running = false;
        }
      }).catch(() => {});
    };
    const entry: Live = { transport, status: 'connecting', refreshAvatar };
    this.live.set(c.id, entry);
    const changed = (status: Live['status'], failure?: ConnectionError) => {
      if (!current()) return;
      entry.status = status;
      if (status !== 'online') avatarLookup = undefined;
      if (status === 'error') {
        entry.connectionError = failure ?? entry.connectionError ?? { stage: 'startup', codes: [] };
        if (entry.retry) return;
        entry.retry = setTimeout(async () => {
          if (!current()) return;
          await this.disconnect(c.id);
          if (this.stopped) return;
          const latest = this.store.list().find((item) => item.id === c.id);
          if (latest?.enabled) this.connect(latest);
        }, 15000);
      } else {
        entry.connectionError = undefined;
        clearTimeout(entry.retry);
        entry.retry = undefined;
        if (status === 'online') {
          refreshAvatar();
          this.wake();
        }
      }
    };
    void transport.start().catch(() => changed('error'));
  }
  private wake() {
    if (this.stopped) return;
    this.requested = true;
    if (this.scan) return;
    this.scan = Promise.resolve()
      .then(async () => {
        while (this.requested && !this.stopped) {
          this.requested = false;
          await this.dispatch();
        }
      })
      .catch(() => {
        /* A transient store or host failure is retried on the next scan. */
      })
      .finally(() => {
        this.scan = undefined;
        if (this.requested && !this.stopped) this.wake();
      });
  }
  private dispatch() {
    const reserved = new Set<string>();
    const scopes = new Set<string>();
    for (const job of this.store.pending()) {
      if (this.stopped) return;
      const live = this.live.get(job.bot);
      if (!this.store.current(job)) {
        this.store.finish(job);
        this.waiting.delete(job.seq);
        continue;
      }
      const scope = JSON.stringify([job.bot, job.scope]);
      if (scopes.has(scope)) continue;
      scopes.add(scope);
      if (!job.target && job.answer === undefined && job.message.attachments?.length &&
          !job.message.text.trim() && !this.store.attachmentsEnabled(job.bot)) {
        job.failed = true;
        job.answer = attachmentsDisabled;
      }
      const binding = !job.target && job.answer === undefined ? this.store.binding(job) : undefined;
      // New workspace/project agents use the durable binding key as their host agent ID.
      const knownAgent = job.target?.agentId ?? binding?.previous?.agentId;
      const agent =
        knownAgent ?? (job.route.kind === 'agent' ? job.route.agentId : (binding?.key ?? scope));
      if (reserved.has(agent)) continue;
      reserved.add(agent);
      if (!live || live.status !== 'online') continue;
      if (this.active.has(agent) || (this.waiting.get(job.seq) ?? 0) > Date.now()) continue;
      const task = binding
        ? this.resolve(job, binding, live.transport)
        : this.run(job, agent, live.transport);
      const work = task
        .catch((error: unknown) => this.retry(job, error, 15000))
        .finally(() => {
          this.active.delete(agent);
          this.wake();
        });
      this.active.set(agent, work);
    }
  }
  private assertCurrent(job: Job) {
    if (this.stopped || !this.store.current(job)) throw new ActionError('消息去向已改变。');
  }
  private retry(job: Job, error: unknown, wait: number) {
    this.waiting.set(job.seq, Date.now() + wait);
    if (this.stopped) return;
    const failures = error instanceof PaseoUnavailableError
      ? Math.min((job.hostConnectionFailures ?? 0) + 1, hostFailureThreshold)
      : undefined;
    if (failures !== job.hostConnectionFailures) {
      job.hostConnectionFailures = failures;
      this.store.update(job);
    }
  }
  private rebuildArchivedWorkspace(job: Job, expectedKey?: string) {
    if (this.stopped || !this.store.current(job)) return;
    const key = expectedKey ?? this.store.binding(job).key;
    if (!this.store.replaceArchivedBinding(job, key)) {
      this.waiting.set(job.seq, Date.now() + 5000);
    }
  }
  private async resolve(job: Job, binding: ReturnType<Store['binding']>, transport: Transport) {
    try {
      if (
        !binding.previous &&
        job.route.kind !== 'agent' &&
        !job.message.chatName &&
        !job.titleResolved &&
        transport.chatName
      ) {
        const name = await transport.chatName(job.message).catch(() => undefined);
        if (this.stopped) return;
        if (!this.store.current(job)) {
          this.store.finish(job);
          return;
        }
        if (name) {
          const bot = this.store.list().find((connection) => connection.id === job.bot);
          if (bot) job.title = bot.name + ' · ' + name;
        }
        job.titleResolved = true;
        this.store.update(job);
      }
      const target = await this.host.resolve(job.route, job.title, binding.key, binding.previous, () =>
        this.assertCurrent(job),
      );
      if (this.stopped) return;
      if (!this.store.current(job)) {
        this.store.finish(job);
        return;
      }
      job.hostConnectionFailures = undefined;
      this.store.bind(job, binding.key, target, { readFeishuHistory: Boolean(transport.readHistory) });
    } catch (error) {
      if (this.stopped) return;
      if (error instanceof ArchivedProjectWorkspaceError) {
        job.hostConnectionFailures = undefined;
        this.rebuildArchivedWorkspace(job, binding.key);
      } else if (error instanceof ActionError) {
        job.hostConnectionFailures = undefined;
        job.failed = true;
        job.answer = error.publicMessage;
        if (error instanceof RouteReviewError) this.store.saveRouteFailure(job, binding.key);
        else this.store.update(job);
      } else {
        this.retry(job, error, 5000);
      }
    }
  }
  private async finishReceipts(job: Job, transport: Transport) {
    const settings = job.feedback;
    if (settings?.channel !== 'feishu') return;
    this.assertCurrent(job);
    const done = settings.completionReaction ?? defaultFeedbackSettings.completionReaction;
    const remove = settings.removeStartReceipt ?? defaultFeedbackSettings.removeStartReceipt;
    const pending: Promise<void>[] = [];
    if (
      done && job.answerDelivered && !job.failed && !job.completionReaction &&
      !job.completionRejected && transport.acknowledge
    ) {
      pending.push(transport.acknowledge(job.message, 'DONE', () => this.assertCurrent(job)).then(
        (receipt) => {
          job.completionReaction = { id: receipt.reactionId };
          this.store.update(job);
        },
        (error) => {
          if (!(error instanceof ReactionRejectedError)) throw error;
          job.completionRejected = true;
          this.store.update(job);
        },
      ));
    }
    if (remove && job.reaction?.id && !job.removedReaction && transport.removeReaction) {
      pending.push(transport.removeReaction(job.message, job.reaction.id).then(() => {
        job.removedReaction = true;
        this.store.update(job);
      }));
    }
    if (remove && job.receipts?.notice && !job.removedNotice && transport.removeNotice) {
      pending.push(transport.removeNotice(job.message, job.receipts.notice).then(() => {
        job.removedNotice = true;
        this.store.update(job);
      }));
    }
    const results = await Promise.allSettled(pending);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure && !this.stopped) {
      job.cleanupAttempts = (job.cleanupAttempts ?? 0) + 1;
      this.store.update(job);
      if (job.cleanupAttempts < 3) throw failure.reason;
      console.warn('[paseo-channel] could not finalize all Feishu receipts');
    }
  }
  private async prepareFeishuHistory(job: Job, agent: string, transport: Transport) {
    if (job.history || job.started || !transport.readHistory) return;
    const canRead = this.store.canReadFeishuHistory(job, agent);
    const preview = canRead && job.message.threadId
      ? await transport.readHistory(job.message, { preview: true }).catch(() => ({
          status: 'unavailable' as const, messages: [],
        }))
      : undefined;
    this.assertCurrent(job);
    if (this.live.get(job.bot)?.transport !== transport) throw new Error('飞书连接已更新，需要重新准备历史。');
    const allowed = this.store.canReadFeishuHistory(job, agent);
    if (preview && 'root' in preview && !this.store.attachmentsEnabled(job.bot)) delete preview.root;
    job.history = {
      root: allowed && preview && 'root' in preview ? preview.root : undefined,
      context: feishuHistoryContext(job.message, job.key, allowed, allowed ? preview : undefined),
      hasMessages: allowed && Boolean(preview?.messages.length),
      cursorKey: randomBytes(32).toString('base64url'),
    };
    this.store.update(job);
  }
  async readRootAttachments(
    agent: string, key: string, ownsTurn: (job: Job) => Promise<boolean>, indexes: number[], signal?: AbortSignal,
  ) {
    const outside = new ActionError('仅可在当前飞书话题回合读取首帖附件。');
    if (this.stopped || signal?.aborted) throw outside;
    const job = this.store.pendingHistoryJob(agent, key);
    const root = job?.history?.root;
    const transport = job && this.live.get(job.bot)?.transport;
    if (!job || !root || !job.message.threadId || !transport?.readAttachments) throw outside;
    const check = () => {
      if (this.stopped || signal?.aborted || this.live.get(job.bot)?.transport !== transport ||
          !this.store.pendingHistoryJob(agent, key) || !this.store.canReadFeishuHistory(job, agent)) throw outside;
      if (!this.store.attachmentsEnabled(job.bot)) throw new ActionError(attachmentsDisabled);
      return true;
    };
    if (this.readingRoot.has(job.seq)) throw new ActionError('本轮正在读取附件，请稍后重试。');
    this.readingRoot.add(job.seq);
    try {
      if (!await ownsTurn(job)) throw outside;
      check();
      const current = await transport.readAttachments(job.message, root.id);
      check();
      const refs = indexes.map(index => {
        const file = current[index - 1];
        if (!file || file.key !== root.attachments[index - 1]?.key)
          throw new ActionError('首帖附件序号无效或原文件已变更。');
        return { ...file, messageId: root.id, label: '首帖附件' + index };
      });
      const { files: saved, notices } = this.store.rootAttachments(job.seq);
      const result = await transferAttachments(refs, transport, this.host, check, [...(job.files ?? []), ...saved], signal);
      if (!await ownsTurn(job)) throw outside;
      check();
      if (!this.store.claimFeishuHistory(job, agent)) throw outside;
      saved.push(...result.files);
      this.store.saveRootAttachments(job.seq, saved, [...notices, ...result.notices]);
      const available = new Map([...(job.files ?? []), ...saved].map(entry => [resourceId(entry), entry.file]));
      const files = refs.flatMap(ref => {
        const match = available.get(resourceId(ref));
        return match ? [{ label: ref.label, type: ref.type, path: match.path }] : [];
      });
      return JSON.stringify({ files, notices: result.notices,
        instruction: result.notices.length ? missingFileInstruction : undefined });
    } finally {
      this.readingRoot.delete(job.seq);
    }
  }
  private async prepareAttachments(job: Job, agent: string, transport: Transport) {
    const { id, attachments, parentId } = job.message;
    if (job.started || job.files || (!attachments?.length && !parentId)) return;
    const check = () => {
      this.assertCurrent(job);
      if (this.live.get(job.bot)?.transport !== transport) throw new Error('飞书连接已更新。');
    };
    const refs = (attachments ?? []).map((file, i) => ({ ...file, messageId: id, label: '附件' + (i + 1) }));
    const notices: string[] = [];
    if (parentId) {
      try {
        if (!this.store.canReadFeishuHistory(job, agent)) throw new ActionError('当前聊天无法读取引用附件。');
        const quoted = await transport.readAttachments!(job.message, parentId);
        check();
        if (quoted.length && !this.store.canReadFeishuHistory(job, agent)) throw new ActionError('引用附件不可用。');
        refs.push(...quoted.map((file, i) => ({ ...file, messageId: parentId, label: '引用附件' + (i + 1) })));
      } catch (error) {
        notices.push(error instanceof ActionError ? error.publicMessage : '引用消息读取失败。');
      }
    }
    check();
    const result = await transferAttachments(refs, transport, this.host, () => {
      check();
      return this.store.attachmentsEnabled(job.bot);
    });
    check();
    job.files = result.files;
    notices.push(...result.notices);
    job.attachmentNotice = notices.join('\n');
    if (!job.message.text.trim()) {
      if (!job.files.length) throw new ActionError(job.attachmentNotice || '请说明要处理的内容。');
      job.message.text = attachmentOnlyPrompt;
    }
    this.store.update(job);
  }
  private async run(job: Job, agent: string, transport: Transport) {
    if (!job.feedback) {
      job.feedback = this.store.receiptSettings(job.bot);
      this.store.update(job);
    }
    const settings = job.feedback;
    if (!settings) return;
    const showProgress = settings.progressEnabled ?? defaultFeedbackSettings.progressEnabled;
    const progress = new RunProgress(job, transport, this.store, settings, () => this.assertCurrent(job));
    const reply = async (text: string, stage: ReplyStage = 'answer') => {
      try {
        await transport.reply(job.message, text, {
          stage,
          assertCurrent: () => this.assertCurrent(job),
          sent: job.sentChunks ?? 0,
          receipt: (value) => {
            (job.receipts ??= {})[stage] = value;
          },
          confirm: (count) => {
            job.sentChunks = count;
            this.store.update(job);
          },
        });
      } catch (error) {
        if (this.stopped) throw error;
        job.replyFailures = (job.replyFailures ?? 0) + 1;
        this.store.update(job);
        if (job.replyFailures < 3) throw error;
        return false;
      }
      return true;
    };
    if (!job.notified && job.answer === undefined) {
      const feedback = settings.channel === 'feishu'
        ? (settings.receiptFeedback ?? defaultFeishuReceiptFeedback) : 'off';
      if (feedback === 'reaction' && !job.reaction && transport.acknowledge) {
        const emoji = settings.receiptEmoji ?? defaultFeishuReceiptEmoji;
        const receipt = await transport.acknowledge(job.message, emoji, () => this.assertCurrent(job))
          .catch(() => undefined);
        if (!receipt && this.stopped) return;
        job.reaction = { emoji, id: receipt?.reactionId };
        this.store.update(job);
      }
      if (showProgress) {
        const richMessage = await progress.start();
        if (!richMessage || feedback === 'text') {
          this.assertCurrent(job);
          await reply('已收到。', 'notice');
        }
      }
      job.replyFailures = 0;
      job.sentChunks = 0;
      job.notified = true;
      this.store.update(job);
    }
    if (this.stopped || !this.store.current(job)) return;
    if (job.answer === undefined) {
      const recovering = job.started;
      const reportProgress = showProgress && !!job.progress?.receipt;
      const feishuProgress = reportProgress && settings.channel === 'feishu';
      let result;
      let needsRouteReview = false;
      try {
        if (settings.channel === 'feishu') {
          await this.prepareFeishuHistory(job, agent, transport);
          await this.prepareAttachments(job, agent, transport);
        }
        const options: RunOptions = {
          historyContext: [
            job.history?.context,
            job.files?.length && '本轮附件顺序为 ' + job.files.map(entry => entry.label).join('、') + '。不要在回复中展示主机路径。',
            job.attachmentNotice && job.attachmentNotice + missingFileInstruction,
          ].filter(Boolean).join('\n') || undefined,
          files: job.files?.map(entry => entry.file),
          turnId: job.turnId,
          projectWorkspaceId: job.route.kind === 'project' ? job.target?.workspaceId : undefined,
          beforeSubmit: () => {
            if (job.files?.length && !this.store.attachmentsEnabled(job.bot)) {
              if (job.started || job.message.text === attachmentOnlyPrompt) throw new ActionError(attachmentsDisabled);
              job.attachmentNotice = attachmentsDisabled;
              job.files = [];
              options.files = [];
              options.historyContext = [job.history?.context, attachmentsDisabled + missingFileInstruction].join('\n');
            }
            if (job.started && !job.hostConnectionFailures) return;
            if (!job.started) {
              const quoted = job.files?.some(entry => entry.messageId !== job.message.id);
              if ((job.history?.hasMessages || quoted) && !this.store.claimFeishuHistory(job, agent)) {
                throw new RouteReviewError('当前聊天的飞书历史来源已改变，请选择独立聊天。');
              }
              job.started = true;
              job.startedAt = Date.now();
            }
            job.hostConnectionFailures = undefined;
            this.store.update(job);
          },
          onTurnKnown: (turnId) => {
            job.turnId = turnId;
            this.store.update(job);
          },
          includeToolDetails: feishuProgress &&
            (settings.progressDetail ?? defaultFeedbackSettings.progressDetail) === 'tools',
          includeTimeline: feishuProgress &&
            (settings.answerPlacement ?? defaultFeedbackSettings.answerPlacement) === 'progress',
          onProgress: reportProgress
            ? (stage, tools, toolCalls, timeline) => progress.observe(stage, tools, toolCalls, timeline)
            : undefined,
          assertCurrent: () => this.assertCurrent(job),
        };
        result = await this.host.run(agent, job.key, job.message.text, recovering, options);
      } catch (error) {
        if (error instanceof ArchivedProjectWorkspaceError) {
          this.rebuildArchivedWorkspace(job);
          return;
        }
        if (!(error instanceof ActionError)) throw error;
        job.failed = true;
        job.canceled = error instanceof CanceledTurnError;
        needsRouteReview = error instanceof RouteReviewError;
        result = { text: error.publicMessage, turnId: error.turnId };
      }
      if (this.stopped || !this.store.current(job)) return;
      if (job.hostConnectionFailures) {
        job.hostConnectionFailures = undefined;
        this.store.update(job);
      }
      job.turnId = result.turnId ?? job.turnId;
      if (result.permission) {
        await progress.observe('等待批准');
        if (!job.permission && (job.permissionRetryAt ?? 0) <= Date.now()) {
          const sent = await reply('这项操作需要批准，请在 Paseo 中处理。', 'permission').catch(
            (error) => {
              if (this.stopped) throw error;
              return undefined;
            },
          );
          if (this.stopped || !this.store.current(job)) return;
          if (sent) {
            job.permission = true;
            job.permissionRetryAt = undefined;
            job.replyFailures = 0;
            job.sentChunks = 0;
          } else {
            job.permissionRetryAt = Date.now() + (sent === false ? 60_000 : 15_000);
          }
          if (sent === false) this.store.issue(job);
          else this.store.update(job);
        }
        this.waiting.set(job.seq, Date.now() + 4000);
        return;
      }
      // A newly observed answer starts its own delivery, including on legacy jobs.
      job.permissionRetryAt = undefined;
      job.replyFailures = 0;
      job.sentChunks = 0;
      job.answer =
        !job.failed && this.store.rebuildNotice(job)
          ? `已创建新工作区，本次从新对话开始。\n\n${result.text || '本轮已完成。'}`
          : result.text;
      const notices = job.history?.root ? this.store.rootAttachments(job.seq).notices : [];
      if (job.attachmentNotice && job.answer !== job.attachmentNotice) notices.unshift(job.attachmentNotice);
      if (notices.length) job.answer = notices.join('\n') + '\n\n' + job.answer;
      job.answeredAt = Date.now();
      if (needsRouteReview) {
        if (!this.store.saveRouteFailure(job)) return;
      } else this.store.update(job);
    }
    const answer = job.answer || '本轮已完成。';
    if (job.answerDelivered === undefined) {
      job.answerDelivered = (await progress.finish(answer)) || (await reply(answer));
      this.store.update(job);
    }
    if (this.stopped || !this.store.current(job)) return;
    const confirmed = job.answerDelivered;
    await this.finishReceipts(job, transport);
    if (this.stopped) return;
    await progress.closeAfterReply();
    this.store.finish(job, confirmed ? 'delivered' : 'unconfirmed');
    this.waiting.delete(job.seq);
  }
}
