import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ActionError, RouteReviewError } from './errors.ts';
import { channelFields, credentialIdentity } from '../shared/channel-fields.ts';
import { connection, connectionAvatar, type Connection, type PublicConnection, type Route } from '../shared/model.ts';
import type { SavedAttachment } from './attachments.ts';
import type { Credentials, HistoryResult, Incoming, ReplyReceipt, ReplyStage } from '../shared/channel.ts';
import { progressView, type JobProgress } from './progress.ts';

export interface BoundAgent {
  workspaceId: string;
  agentId: string;
}
type Binding = { key: string; previous?: BoundAgent };
const jobColumns = `seq INTEGER PRIMARY KEY AUTOINCREMENT,
  bot TEXT REFERENCES bots ON DELETE CASCADE, receipt TEXT, data TEXT, UNIQUE(bot,receipt)`;
const recentSenderLimit = 100;
const recentSenderAge = 30 * 24 * 60 * 60 * 1000;
export interface Job {
  seq: number;
  bot: string;
  message: Incoming;
  route: Route;
  scope: string;
  key: string;
  title: string;
  titleResolved?: boolean;
  target?: BoundAgent;
  started: boolean;
  notified: boolean;
  turnId?: string;
  replyFailures?: number;
  hostConnectionFailures?: number;
  permission: boolean;
  permissionRetryAt?: number;
  answer?: string;
  sentChunks?: number;
  receipts?: Partial<Record<ReplyStage, ReplyReceipt>>;
  reaction?: { id?: string; emoji: string };
  completionReaction?: { id?: string };
  startedAt?: number;
  answeredAt?: number;
  failed?: boolean;
  canceled?: boolean;
  progress?: JobProgress;
  files?: SavedAttachment[];
  attachmentNotice?: string;
  history?: { root?: HistoryResult['root']; context: string; hasMessages: boolean; cursorKey: string };
  answerDelivered?: boolean;
  cleanupAttempts?: number;
  completionRejected?: boolean;
  removedReaction?: boolean;
  removedNotice?: boolean;
  feedback?: ReturnType<Store['receiptSettings']>;
}
type BotRow = {
  spec: string;
  owner: string | null;
  hasCredentials: number;
  revision: string;
  avatarUrl?: string | null;
  lastUnconfirmed?: number;
  needsRouteReview?: number;
  dispatchBlocked?: number;
};
export const hostFailureThreshold = 2;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = (route: Route) =>
  route.kind === 'agent'
    ? 'agent:' + route.agentId
    : route.kind === 'workspace'
      ? 'workspace:' + route.workspaceId
      : 'project:' + route.projectId;

function scopeRoute(config: Connection, kind: string, who: string) {
  const rule =
    kind === 'group'
      ? config.groups.find((g) => g.chatId === who)
      : config.dmOverrides.find((d) => d.senderId === who);
  return {
    route: kind === 'group' && !rule ? undefined : (rule?.route ?? config.route),
    override: Boolean(rule?.route),
    separateThreads: rule && 'separateThreads' in rule && rule.separateThreads,
  };
}

function destination(config: Connection, owner: string | null, msg: Incoming) {
  const group = config.groups.find((g) => g.chatId === msg.chatId);
  if (!owner || !config.enabled) return;
  const platformPrivateAccess = config.channel === 'feishu' && config.feishuPrivateAccess === 'platform';
  if (msg.kind === 'dm' && msg.senderId !== owner && !platformPrivateAccess) return;
  if (msg.kind === 'group') {
    if (!msg.mentioned || !group) return;
    const listed = group.members.includes(msg.senderId);
    const allowed = group.accessMode === 'blocklist' ? !listed : msg.senderId === owner || listed;
    if (!allowed) return;
  }
  const route =
    (msg.kind === 'dm'
      ? config.dmOverrides.find((d) => d.senderId === msg.senderId)?.route
      : group?.route) ?? config.route;
  if (!route) return;
  const thread =
    msg.kind === 'group' &&
    config.channel === 'feishu' &&
    group?.separateThreads &&
    route.kind !== 'agent'
      ? msg.threadId
      : undefined;
  return {
    route,
    scope: JSON.stringify([msg.kind, msg.kind === 'dm' ? msg.senderId : msg.chatId, thread ?? '']),
  };
}

function storedConnection(spec: string) {
  const raw = JSON.parse(spec);
  if (raw.channel === 'feishu' && raw.receiveAttachments === undefined && raw.feishuAttachments !== undefined)
    raw.receiveAttachments = raw.feishuAttachments;
  return connection.parse(raw);
}

export class Store {
  private db: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const file = join(dir, 'channel.sqlite');
    closeSync(openSync(file, 'a', 0o600));
    chmodSync(file, 0o600);
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS bots (id TEXT PRIMARY KEY,revision TEXT NOT NULL,spec TEXT NOT NULL,owner TEXT,credentials TEXT, pair_hash TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS avatars (bot TEXT PRIMARY KEY REFERENCES bots ON DELETE CASCADE,source TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identities (bot TEXT PRIMARY KEY REFERENCES bots ON DELETE CASCADE,channel TEXT NOT NULL,remote TEXT NOT NULL,UNIQUE(channel,remote));
      CREATE TABLE IF NOT EXISTS discoveries (bot TEXT REFERENCES bots ON DELETE CASCADE,chat TEXT,sender TEXT,name TEXT,seen INTEGER,PRIMARY KEY(bot,chat,sender));
      CREATE TABLE IF NOT EXISTS recent_senders (bot TEXT NOT NULL REFERENCES bots ON DELETE CASCADE,sender TEXT NOT NULL,seen INTEGER NOT NULL,PRIMARY KEY(bot,sender));
      CREATE TABLE IF NOT EXISTS bindings (bot TEXT REFERENCES bots ON DELETE CASCADE,scope TEXT,destination TEXT,key TEXT UNIQUE,target TEXT,shared INTEGER,PRIMARY KEY(bot,scope));
      CREATE TABLE IF NOT EXISTS feishu_history_bindings (binding_key TEXT PRIMARY KEY REFERENCES bindings(key) ON DELETE CASCADE,source TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feishu_history_sources (agent TEXT PRIMARY KEY,source TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS route_issues (binding_key TEXT PRIMARY KEY REFERENCES bindings(key) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS rebuild_notices (binding_key TEXT PRIMARY KEY REFERENCES bindings(key) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS jobs (${jobColumns});
      CREATE TABLE IF NOT EXISTS feishu_root_attachments (seq INTEGER PRIMARY KEY REFERENCES jobs ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reply_issues (bot TEXT PRIMARY KEY REFERENCES bots ON DELETE CASCADE, last_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries (seq INTEGER PRIMARY KEY REFERENCES jobs ON DELETE CASCADE,summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS canceled_turns (seq INTEGER REFERENCES jobs ON DELETE CASCADE,
        turn_id TEXT NOT NULL, PRIMARY KEY(seq,turn_id));
    `);
    this.migrateJobSequences();
    this.db.prepare('DELETE FROM recent_senders WHERE seen<?').run(Date.now() - recentSenderAge);
  }
  private migrateJobSequences() {
    // Dropping the legacy parent table with FK enforcement on would erase its deliveries.
    this.db.exec('PRAGMA foreign_keys=OFF');
    try {
      this.atomic(() => {
        const schema = this.db
          .prepare("SELECT sql FROM sqlite_schema WHERE name='jobs' AND type='table'")
          .get();
        if (/\bAUTOINCREMENT\b/i.test(String(schema?.sql))) return;
        this.db.exec(`CREATE TABLE jobs_with_sequence (${jobColumns});
          INSERT INTO jobs_with_sequence(seq,bot,receipt,data) SELECT seq,bot,receipt,data FROM jobs;
          DROP TABLE jobs;
          ALTER TABLE jobs_with_sequence RENAME TO jobs;`);
      });
    } finally {
      this.db.exec('PRAGMA foreign_keys=ON');
    }
  }
  close() {
    this.db.close();
  }
  private atomic<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  private row(id: string) {
    return this.db
      .prepare(
        'SELECT spec,owner,revision,credentials IS NOT NULL AS hasCredentials FROM bots WHERE id=?',
      )
      .get(id) as BotRow | undefined;
  }
  list({ includeAvatars = false } = {}): PublicConnection[] {
    return (
      this.db
        .prepare(
          `SELECT spec,owner,revision,credentials IS NOT NULL AS hasCredentials,
            ${includeAvatars ? '(SELECT source FROM avatars WHERE bot=bots.id) AS avatarUrl,' : ''}
            (SELECT last_at FROM reply_issues WHERE bot=bots.id) AS lastUnconfirmed,
            EXISTS (SELECT 1 FROM bindings JOIN route_issues ON binding_key=key WHERE bot=bots.id) AS needsRouteReview,
            EXISTS (SELECT 1 FROM jobs WHERE bot=bots.id AND json_extract(data,'$.hostConnectionFailures')>=?) AS dispatchBlocked
          FROM bots ORDER BY rowid`,
        )
        .all(hostFailureThreshold) as unknown as BotRow[]
    ).map((row) => {
      const spec = storedConnection(row.spec);
      return {
        ...spec,
        revision: row.revision,
        ...(row.avatarUrl && { avatarUrl: row.avatarUrl }),
        lastUnconfirmed: row.lastUnconfirmed ?? undefined,
        needsRouteReview: row.needsRouteReview ? true : undefined,
        dispatchBlocked: spec.enabled && row.dispatchBlocked ? true : undefined,
        owner: row.owner,
        hasCredentials: !!row.hasCredentials,
        status: spec.enabled ? 'connecting' : 'disabled',
      };
    });
  }
  avatar(id: string) {
    const source = this.db.prepare('SELECT source FROM avatars WHERE bot=?').get(id)?.source;
    return typeof source === 'string' ? source : undefined;
  }
  saveAvatar(id: string, source: string | null) {
    if (source === null) {
      this.db.prepare('DELETE FROM avatars WHERE bot=?').run(id);
    } else {
      if (!connectionAvatar.safeParse(source).success) return false;
      this.db.prepare(`INSERT INTO avatars(bot,source) VALUES(?,?)
        ON CONFLICT(bot) DO UPDATE SET source=excluded.source WHERE avatars.source<>excluded.source`)
        .run(id, source);
    }
    return true;
  }
  credentials(id: string): Credentials | undefined {
    const raw = this.db.prepare('SELECT credentials FROM bots WHERE id=?').get(id)?.credentials;
    return typeof raw === 'string' ? JSON.parse(raw) : undefined;
  }
  attachmentsEnabled(id: string) {
    const row = this.row(id);
    return !!row && storedConnection(row.spec).receiveAttachments !== false;
  }
  receiptSettings(id: string) {
    const row = this.row(id);
    if (row) {
      const { channel, receiptFeedback, receiptEmoji, completionReaction, removeStartReceipt,
        progressEnabled, answerPlacement, progressDetail, cardTemplateId } = storedConnection(row.spec);
      return { channel, receiptFeedback, receiptEmoji, completionReaction, removeStartReceipt,
        progressEnabled, answerPlacement, progressDetail, cardTemplateId };
    }
  }
  progressDetails(bot: string, chatId: string, sourceId: string, progressId: string) {
    const row = this.db.prepare(`SELECT jobs.data, deliveries.summary FROM jobs
      LEFT JOIN deliveries ON jobs.seq=deliveries.seq WHERE jobs.bot=? AND jobs.receipt=?`)
      .get(bot, JSON.stringify([chatId, sourceId]));
    if (!row) return;
    if (typeof row.data === 'string') {
      const job = JSON.parse(row.data) as Job;
      if (job.progress?.receipt?.messageId === progressId) return progressView(job.progress).details;
    } else if (typeof row.summary === 'string') {
      const summary = JSON.parse(row.summary);
      if (summary.progress?.messageId === progressId) return summary.progress.details as string;
    }
  }
  recordCanceled(agentId: string, turnId: string) {
    // Keep the terminal event separate from the active writer's JSON snapshot.
    // A short turn can end between host admission and the first timeline poll.
    this.db.prepare(`INSERT OR IGNORE INTO canceled_turns(seq, turn_id) SELECT seq, ? FROM jobs
      WHERE json_extract(data,'$.target.agentId')=? AND
      (json_extract(data,'$.turnId')=? OR (json_extract(data,'$.turnId') IS NULL AND json_extract(data,'$.started')=1))`)
      .run(turnId, agentId, turnId);
  }
  wasCanceled(agentId: string, turnId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM canceled_turns JOIN jobs USING(seq)
      WHERE turn_id=? AND json_extract(data,'$.target.agentId')=? AND json_extract(data,'$.turnId')=?`)
      .get(turnId, agentId, turnId);
  }
  save(
    input: Connection,
    credentials?: Credentials,
    expectedRevision?: string | null,
    verifiedIdentity?: { remote: string; previous?: string },
  ) {
    const config = connection.parse(input);
    const groupIds = new Set(config.groups.map((g) => g.chatId));
    if (
      groupIds.size !== config.groups.length ||
      new Set(config.dmOverrides.map((d) => d.senderId)).size !== config.dmOverrides.length
    )
      throw new Error('同一会话只能设置一个消息去向。');
    this.atomic(() => {
      const old = this.row(config.id);
      if (expectedRevision !== undefined && (old?.revision ?? null) !== expectedRevision)
        throw new Error('连接已更新，请刷新后再修改。');
      const previous = old ? storedConnection(old.spec) : undefined;
      if (previous && previous.channel !== config.channel)
        throw new Error('已有连接的渠道不能更改。');
      if (config.channel !== 'feishu') {
        delete config.feishuPrivateAccess;
      } else if (!old || previous?.feishuPrivateAccess === 'platform') {
        config.feishuPrivateAccess = 'platform';
      } else if (config.feishuPrivateAccess === 'platform' && !old.owner) {
        throw new Error('请先完成所有者配对，再启用飞书应用使用范围。');
      }
      const existing = this.credentials(config.id);
      const updated = credentials ?? existing;
      if (
        updated &&
        (channelFields[config.channel].some((f) => !updated[f.key]?.trim()) ||
          Object.keys(updated).some((key) => !channelFields[config.channel].some((f) => f.key === key)))
      )
        throw new Error('请填写该机器人的完整凭据。');
      if (!updated && config.enabled) throw new Error('启用连接前需录入凭据。');
      const { kind, field: identityField } = credentialIdentity[config.channel];
      if (updated) {
        if (existing && existing[identityField] !== updated[identityField]) {
          const previous = this.remoteIdentity(config.id) ?? verifiedIdentity?.previous;
          if (
            kind !== 'rotating' ||
            !verifiedIdentity ||
            (previous ? previous !== verifiedIdentity.remote : !!old?.owner)
          )
            throw new Error('不同机器人身份请新建连接。');
        }
        for (const other of this.list()) {
          if (
            other.id !== config.id &&
            other.channel === config.channel &&
            this.credentials(other.id)?.[identityField] === updated[identityField]
          )
            throw new Error('该机器人已存在连接。');
        }
      }
      this.db
        .prepare(
          'INSERT INTO bots(id,spec,credentials,revision) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET spec=excluded.spec,credentials=excluded.credentials,revision=excluded.revision',
        )
        .run(config.id, JSON.stringify(config), updated ? JSON.stringify(updated) : null, randomUUID());
      if (verifiedIdentity) this.identify(config.id, config.channel, verifiedIdentity.remote);
      if (previous) this.releaseChangedBindings(config, previous);
    });
  }
  private releaseChangedBindings(config: Connection, previous: Connection) {
    const rows = this.db
      .prepare(`SELECT scope,destination,route_issues.binding_key AS flagged,
          target IS NULL AND rebuild_notices.binding_key IS NOT NULL AS rebuilding
        FROM bindings LEFT JOIN route_issues ON route_issues.binding_key=key
        LEFT JOIN rebuild_notices ON rebuild_notices.binding_key=key WHERE bot=?`)
      .all(config.id);
    for (const row of rows) {
      const [kind, who, thread] = JSON.parse(String(row.scope));
      const next = scopeRoute(config, kind, who);
      const { route } = next;
      const old = row.flagged ? scopeRoute(previous, kind, who) : undefined;
      const corrected =
        old && !row.rebuilding &&
        (next.override !== old.override || JSON.stringify(route) !== JSON.stringify(old.route));
      if (
        !route || identity(route) !== row.destination || (thread && !next.separateThreads) || corrected
      ) {
        this.db.prepare('DELETE FROM bindings WHERE bot=? AND scope=?').run(config.id, row.scope);
      } else if (route.kind === 'agent') {
        this.db
          .prepare('UPDATE bindings SET shared=? WHERE bot=? AND scope=?')
          .run(+route.share, config.id, row.scope);
      }
    }
  }
  remoteIdentity(id: string) {
    return this.db.prepare('SELECT remote FROM identities WHERE bot=?').get(id)?.remote;
  }
  identify(id: string, channel: string, remote: string) {
    const existing = this.remoteIdentity(id);
    if (existing && existing !== remote) throw new Error('机器人身份与原连接不符。');
    try {
      this.db
        .prepare('INSERT INTO identities(bot,channel,remote) VALUES(?,?,?) ON CONFLICT(bot) DO NOTHING')
        .run(id, channel, remote);
    } catch {
      throw new Error('机器人身份已归属其他连接。');
    }
  }
  remove(id: string, expectedRevision: string) {
    if (!this.db.prepare('DELETE FROM bots WHERE id=? AND revision=?').run(id, expectedRevision).changes)
      throw new Error('连接已更新，请刷新后再移除。');
  }
  pair(id: string) {
    const code = 'PC-' + randomBytes(9).toString('hex').toUpperCase();
    const expiresAt = Date.now() + 5 * 60_000;
    const res = this.db
      .prepare('UPDATE bots SET pair_hash=?,expires=? WHERE id=? AND owner IS NULL')
      .run(digest(code), expiresAt, id);
    if (!res.changes) throw new Error('连接不存在或已完成配对。');
    return { code, expiresAt };
  }
  discoveries(bot: string) {
    return this.db
      .prepare(
        'SELECT chat AS chatId,name,sender AS senderId FROM discoveries WHERE bot=? ORDER BY seen DESC LIMIT 100',
      )
      .all(bot) as unknown as { chatId: string; name: string; senderId: string }[];
  }
  recentSenders(bot: string): { senderId: string; seenAt: number }[] {
    const row = this.row(bot);
    if (!row?.owner || storedConnection(row.spec).channel !== 'feishu') return [];
    const cutoff = Date.now() - recentSenderAge;
    this.db.prepare('DELETE FROM recent_senders WHERE bot=? AND seen<?').run(bot, cutoff);
    const observations = this.db.prepare(`
      WITH observations AS (
        SELECT sender,seen FROM recent_senders WHERE bot=? AND seen>=?
        UNION ALL
        SELECT sender,seen FROM discoveries WHERE bot=? AND seen>=?
      )
      SELECT sender AS senderId,MAX(seen) AS seenAt FROM observations
      GROUP BY sender ORDER BY seenAt DESC,sender LIMIT ?
    `).all(bot, cutoff, bot, cutoff, recentSenderLimit);
    return observations.map(({ senderId, seenAt }) => ({ senderId: String(senderId), seenAt: Number(seenAt) }));
  }
  private recordRecentSender(bot: string, sender: string, seen: number, cutoff: number) {
    this.db.prepare(`
      INSERT INTO recent_senders(bot,sender,seen) VALUES(?,?,?)
      ON CONFLICT(bot,sender) DO UPDATE SET seen=MAX(recent_senders.seen,excluded.seen)
    `).run(bot, sender, seen);
    this.db.prepare(`
      DELETE FROM recent_senders WHERE bot=? AND (seen<? OR sender IN (
        SELECT sender FROM recent_senders WHERE bot=? ORDER BY seen DESC,sender LIMIT -1 OFFSET ?
      ))
    `).run(bot, cutoff, bot, recentSenderLimit);
  }
  configuredGroupIds(bot: string) {
    const row = this.row(bot);
    return row ? storedConnection(row.spec).groups.map(({ chatId }) => chatId) : [];
  }
  fillDiscoveryName(bot: string, chatId: string, name: string) {
    this.db
      .prepare("UPDATE discoveries SET name=? WHERE bot=? AND chat=? AND (name=chat OR name='')")
      .run(name, bot, chatId);
  }
  accept(bot: string, message: Incoming): 'paired' | 'queued' | undefined {
    return this.atomic(() => {
      const row = this.row(bot);
      if (!row) return;
      const config = storedConnection(row.spec);
      if (!config.enabled) return;
      if (message.kind === 'dm' && /^PC-[0-9A-F]{18}$/i.test(message.text.trim())) {
        const result = this.db
          .prepare(
            'UPDATE bots SET owner=?,pair_hash=NULL,expires=NULL WHERE id=? AND owner IS NULL AND pair_hash=? AND expires>?',
          )
          .run(message.senderId, bot, digest(message.text.trim().toUpperCase()), Date.now());
        return result.changes ? 'paired' : undefined;
      }
      if (!row.owner) return;
      const receivedAt = Date.now();
      const feishu = config.channel === 'feishu';
      const sentAt = message.sentAt;
      const seen = feishu && sentAt !== undefined && Number.isSafeInteger(sentAt) && sentAt > 0
        ? Math.min(sentAt, receivedAt)
        : receivedAt;
      const groupMention = message.kind === 'group' && message.mentioned;
      if (feishu && (message.kind === 'dm' || groupMention)) {
        this.recordRecentSender(bot, message.senderId, seen, receivedAt - recentSenderAge);
        if (groupMention && !message.text.trim() && !message.attachments?.length && !message.parentId) return;
      }
      if (groupMention) {
        this.db
          .prepare(`INSERT INTO discoveries(bot,chat,sender,name,seen) VALUES(?,?,?,?,?)
            ON CONFLICT(bot,chat,sender) DO UPDATE SET
              name=CASE WHEN excluded.name=excluded.chat THEN discoveries.name ELSE excluded.name END,
              seen=CASE WHEN ? THEN MAX(discoveries.seen,excluded.seen) ELSE excluded.seen END`)
          .run(bot, message.chatId, message.senderId, message.chatName?.trim() || message.chatId, seen, +feishu);
        this.db
          .prepare(
            'DELETE FROM discoveries WHERE bot=? AND rowid NOT IN (SELECT rowid FROM discoveries WHERE bot=? ORDER BY seen DESC,rowid DESC LIMIT 100)',
          )
          .run(bot, bot);
      }
      const dest = destination(config, row.owner, message);
      if (!dest) return;
      const receipt = JSON.stringify([message.chatId, message.id]);
      if (this.db.prepare('SELECT 1 FROM jobs WHERE bot=? AND receipt=?').get(bot, receipt)) return;
      const title = config.name + ' · ' + (message.chatName ?? message.chatId);
      const job: Omit<Job, 'seq'> = {
        bot,
        message,
        ...dest,
        key: 'channel-' + digest(JSON.stringify([bot, receipt])),
        title,
        started: false,
        notified: false,
        permission: false,
      };
      this.db
        .prepare('INSERT INTO jobs(bot,receipt,data) VALUES(?,?,?)')
        .run(bot, receipt, JSON.stringify(job));
      return 'queued';
    });
  }
  pending(): Job[] {
    return this.db
      .prepare('SELECT seq,data FROM jobs WHERE data IS NOT NULL ORDER BY seq')
      .all()
      .map((r) => ({ ...JSON.parse(String(r.data)), seq: Number(r.seq) }));
  }
  pendingHistoryJob(agentId: string, key: string): Job | undefined {
    const rows = this.db.prepare(`SELECT seq,data FROM jobs WHERE
      json_extract(data,'$.target.agentId')=? AND json_extract(data,'$.key')=? AND
      json_extract(data,'$.started')=1 AND json_extract(data,'$.answer') IS NULL LIMIT 2`)
      .all(agentId, key);
    if (rows.length !== 1) return;
    const job: Job = { ...JSON.parse(String(rows[0].data)), seq: Number(rows[0].seq) };
    if (this.current(job)) return job;
  }
  private currentRoute(job: Job): Route | undefined {
    const row = this.db
      .prepare(
        `SELECT bots.spec,bots.owner FROM jobs JOIN bots ON bots.id=jobs.bot
        WHERE jobs.seq=? AND jobs.bot=? AND jobs.receipt=? AND jobs.data IS NOT NULL`,
      )
      .get(job.seq, job.bot, JSON.stringify([job.message.chatId, job.message.id])) as
      | Pick<BotRow, 'spec' | 'owner'>
      | undefined;
    if (!row) return;
    const dest = destination(storedConnection(row.spec), row.owner, job.message);
    if (dest?.scope !== job.scope || identity(dest.route) !== identity(job.route)) return;
    if (
      job.route.kind === 'agent' &&
      dest.route.kind === 'agent' &&
      dest.route.share !== job.route.share
    )
      return;
    return dest.route;
  }
  private sharingConflict(route: Route, key: string, agentId: string) {
    const shared = route.kind === 'agent' && route.share;
    return this.db
      .prepare(
        `
        SELECT 1 FROM bindings WHERE json_extract(target,'$.agentId')=? AND key<>?
          AND (?=0 OR shared IS NOT 1) LIMIT 1
      `,
      )
      .get(agentId, key, +shared);
  }
  private historySource(job: Job) {
    const appId = this.credentials(job.bot)?.appId;
    if (!appId) return;
    const who = job.message.kind === 'dm' ? job.message.senderId : job.message.chatId;
    return digest(JSON.stringify([job.bot, appId, job.message.kind, who, job.message.chatId]));
  }
  private recordedHistorySource(agentId: string) {
    return this.db.prepare('SELECT source FROM feishu_history_sources WHERE agent=?').get(agentId)?.source;
  }
  private historyConflict(job: Job, agentId: string) {
    const source = this.historySource(job) ?? '';
    const recorded = this.recordedHistorySource(agentId);
    return (recorded !== undefined && recorded !== source) || Boolean(this.db.prepare(`
      SELECT 1 FROM feishu_history_bindings JOIN bindings ON bindings.key=binding_key
      WHERE json_extract(target,'$.agentId')=? AND source<>? LIMIT 1
    `).get(agentId, source));
  }
  private otherSourceBinding(job: Job, agentId: string) {
    const { kind, chatId, senderId } = job.message;
    const who = kind === 'group' ? chatId : senderId;
    return this.db.prepare(`SELECT 1 FROM bindings
      WHERE json_extract(target,'$.agentId')=? AND
      (bot<>? OR json_extract(scope,'$[0]')<>? OR json_extract(scope,'$[1]')<>?) LIMIT 1`)
      .get(agentId, job.bot, kind, who);
  }
  private availableHistorySource(job: Job, agentId: string) {
    if (job.target?.agentId !== agentId || !this.current(job) || this.otherSourceBinding(job, agentId)) return;
    return this.historySource(job);
  }
  canReadFeishuHistory(job: Job, agentId: string) {
    return this.availableHistorySource(job, agentId) !== undefined;
  }
  claimFeishuHistory(job: Job, agentId: string) {
    return this.atomic(() => {
      const source = this.availableHistorySource(job, agentId);
      if (!source) return false;
      // The association outlives routing and credentials because the agent keeps the conversation.
      this.db.prepare('INSERT OR IGNORE INTO feishu_history_sources(agent,source) VALUES(?,?)')
        .run(agentId, source);
      return true;
    });
  }
  current(job: Job) {
    const route = this.currentRoute(job);
    if (!route) return false;
    if (!job.target) return true;
    const { agentId } = job.target;
    const binding = this.db
      .prepare("SELECT key FROM bindings WHERE bot=? AND scope=? AND json_extract(target,'$.agentId')=?")
      .get(job.bot, job.scope, agentId);
    return typeof binding?.key === 'string' && !this.historyConflict(job, agentId) &&
      !this.sharingConflict(route, binding.key, agentId);
  }
  binding(job: Job): Binding {
    const dest = identity(job.route);
    const row = this.db
      .prepare(`SELECT key,target,destination,
          target IS NULL AND rebuild_notices.binding_key IS NOT NULL AS rebuilding
        FROM bindings LEFT JOIN rebuild_notices ON rebuild_notices.binding_key=key
        WHERE bot=? AND scope=?`)
      .get(job.bot, job.scope);
    if (row?.destination === dest) {
      // Preserve a pending replacement's identity and notice while retrying with updated settings.
      if (row.rebuilding) {
        const route = this.currentRoute(job);
        if (route && JSON.stringify(route) !== JSON.stringify(job.route)) {
          job.route = route;
          this.update(job);
        }
      }
      return { key: String(row.key), previous: row.target ? JSON.parse(String(row.target)) : undefined };
    }
    const key = randomUUID();
    this.db
      .prepare('INSERT OR REPLACE INTO bindings(bot,scope,destination,key) VALUES(?,?,?,?)')
      .run(job.bot, job.scope, dest, key);
    return { key };
  }
  replaceArchivedBinding(job: Job, expectedKey: string) {
    if (job.started || job.turnId || job.answer !== undefined) return false;
    return this.atomic(() => {
      const route = this.currentRoute(job);
      if (route?.kind !== 'project' || (job.target && !this.current(job))) return false;
      const previous = this.db
        .prepare(`SELECT key,binding_key AS flagged FROM bindings
          LEFT JOIN route_issues ON binding_key=key WHERE bot=? AND scope=?`)
        .get(job.bot, job.scope);
      if (previous?.key !== expectedKey) return false;

      // Allocate the replacement before calling Paseo so retries reuse its IDs.
      const key = randomUUID();
      this.db.prepare('DELETE FROM bindings WHERE key=?').run(previous.key);
      this.db
        .prepare('INSERT INTO bindings(bot,scope,destination,key) VALUES(?,?,?,?)')
        .run(job.bot, job.scope, identity(route), key);
      if (previous.flagged) this.db.prepare('INSERT INTO route_issues(binding_key) VALUES(?)').run(key);
      this.db.prepare('INSERT INTO rebuild_notices(binding_key) VALUES(?)').run(key);
      this.update({ ...job, route, target: undefined, history: undefined });
      return true;
    });
  }
  rebuildNotice(job: Job) {
    if (!job.target) return;
    const notice = this.db
      .prepare(`SELECT binding_key FROM rebuild_notices JOIN bindings ON binding_key=key
        WHERE bot=? AND scope=? AND json_extract(target,'$.agentId')=?`)
      .get(job.bot, job.scope, job.target.agentId)?.binding_key;
    if (typeof notice === 'string') return notice;
  }
  bind(job: Job, key: string, target: BoundAgent, options?: { readFeishuHistory: boolean }) {
    this.atomic(() => {
      const route = this.currentRoute(job);
      if (!route) throw new ActionError('消息去向已改变。');
      const source = options?.readFeishuHistory ? this.historySource(job) : undefined;
      const elsewhere = source && this.otherSourceBinding(job, target.agentId);
      const existing = elsewhere && this.db.prepare(
        "SELECT 1 FROM bindings WHERE key=? AND json_extract(target,'$.agentId')=?",
      ).get(key, target.agentId);
      if (this.historyConflict(job, target.agentId) || (elsewhere && !existing))
        throw new RouteReviewError('该聊天已用于其他会话的飞书历史，请选择独立聊天。');
      if (this.sharingConflict(route, key, target.agentId))
        throw new ActionError('目标聊天已被其他会话使用，请为所有绑定显式开启共享。');
      const shared = route.kind === 'agent' && route.share;
      if (
        !this.db
          .prepare('UPDATE bindings SET target=?,shared=? WHERE key=? AND bot=? AND scope=?')
          .run(JSON.stringify(target), +shared, key, job.bot, job.scope).changes
      )
        throw new ActionError('消息去向已改变。');
      if (source && !elsewhere)
        this.db.prepare('INSERT OR IGNORE INTO feishu_history_bindings(binding_key,source) VALUES(?,?)').run(key, source);
      this.db.prepare('DELETE FROM route_issues WHERE binding_key=?').run(key);
      job.target = target;
      this.update(job);
    });
  }
  // Tool calls and progress updates write independently during a running turn.
  rootAttachments(seq: number): { files: SavedAttachment[]; notices: string[] } {
    const row = this.db.prepare('SELECT data FROM feishu_root_attachments WHERE seq=?').get(seq);
    return row ? JSON.parse(String(row.data)) : { files: [], notices: [] };
  }
  saveRootAttachments(seq: number, files: SavedAttachment[], notices: string[]) {
    this.db.prepare('INSERT OR REPLACE INTO feishu_root_attachments(seq,data) VALUES(?,?)')
      .run(seq, JSON.stringify({ files, notices: [...new Set(notices)] }));
  }
  update(job: Job) {
    return this.db
      .prepare('UPDATE jobs SET data=? WHERE seq=? AND data IS NOT NULL')
      .run(JSON.stringify(job), job.seq).changes;
  }
  saveRouteFailure(job: Job, bindingKey?: string) {
    return this.atomic(() => {
      const route = this.currentRoute(job);
      if (!route || (job.target && !this.current(job))) return false;
      if (!job.target && !job.started && JSON.stringify(job.route) !== JSON.stringify(route)) {
        job.route = route;
        delete job.failed;
        delete job.answer;
        this.update(job);
        return false;
      }
      const binding = this.db
        .prepare('SELECT key FROM bindings WHERE bot=? AND scope=?')
        .get(job.bot, job.scope);
      if (!binding || (bindingKey && binding.key !== bindingKey)) return false;
      this.db.prepare('INSERT OR IGNORE INTO route_issues(binding_key) VALUES(?)').run(binding.key);
      this.update(job);
      return true;
    });
  }
  private recordIssue(bot: string) {
    this.db.prepare('INSERT OR REPLACE INTO reply_issues(bot,last_at) VALUES(?,?)').run(bot, Date.now());
  }
  issue(job: Job) {
    this.atomic(() => {
      if (this.update(job)) this.recordIssue(job.bot);
    });
  }
  finish(job: Job, outcome?: 'delivered' | 'unconfirmed') {
    this.atomic(() => {
      const completed = this.db
        .prepare('UPDATE jobs SET data=NULL WHERE seq=? AND data IS NOT NULL')
        .run(job.seq);
      this.db.prepare('DELETE FROM feishu_root_attachments WHERE seq=?').run(job.seq);
      this.db.prepare('DELETE FROM canceled_turns WHERE seq=?').run(job.seq);
      if (!completed.changes || !outcome) return;
      if (outcome === 'unconfirmed') this.recordIssue(job.bot);
      else if (!job.failed) {
        const notice = this.rebuildNotice(job);
        if (notice) this.db.prepare('DELETE FROM rebuild_notices WHERE binding_key=?').run(notice);
      }
      const summary = {
        outcome,
        turnId: job.turnId,
        receipts: job.receipts,
        reaction: job.reaction,
        completionReaction: job.completionReaction,
        progress: job.feedback?.channel === 'discord' && job.progress?.receipt
          ? { messageId: job.progress.receipt.messageId, details: progressView(job.progress).details }
          : undefined,
        replyTo: {
          chatId: job.message.chatId,
          messageId: job.message.id,
          threadId: job.message.threadId,
        },
        kind: job.message.kind,
        thread: !!job.message.threadId,
        scope: digest(job.scope).slice(0, 12),
        route: job.route.kind,
        agent: job.target ? digest(job.target.agentId).slice(0, 12) : null,
        workspace: job.target ? digest(job.target.workspaceId).slice(0, 12) : null,
        startedAt: job.startedAt,
        answeredAt: job.answeredAt,
        finishedAt: Date.now(),
        failed: !!job.failed,
      };
      this.db
        .prepare('INSERT INTO deliveries(seq,summary) VALUES(?,?)')
        .run(job.seq, JSON.stringify(summary));
    });
  }
}
