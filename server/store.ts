import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ActionError } from './errors.ts';
import { channelFields } from '../shared/channel-fields.ts';
import { connection, type Connection, type PublicConnection, type Route } from '../shared/model.ts';
import type { Credentials, Incoming } from '../shared/channel.ts';

export interface BoundAgent {
  workspaceId: string;
  agentId: string;
}
type Binding = { key: string; previous?: BoundAgent };
export interface Job {
  seq: number;
  bot: string;
  message: Incoming;
  route: Route;
  scope: string;
  key: string;
  title: string;
  target?: BoundAgent;
  started: boolean;
  notified: boolean;
  permission: boolean;
  answer?: string;
  sentChunks?: number;
  startedAt?: number;
  answeredAt?: number;
  failed?: boolean;
}
type BotRow = { spec: string; owner: string | null; hasCredentials: number; revision: string };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = (route: Route) =>
  route.kind === 'agent'
    ? 'agent:' + route.agentId
    : route.kind === 'workspace'
      ? 'workspace:' + route.workspaceId
      : 'project:' + route.projectId;

function destination(config: Connection, owner: string | null, msg: Incoming) {
  const group = config.groups.find((g) => g.chatId === msg.chatId);
  if (!owner || !config.enabled) return;
  if (msg.kind === 'dm' && msg.senderId !== owner) return;
  if (
    msg.kind === 'group' &&
    (!msg.mentioned || !group || (msg.senderId !== owner && !group.members.includes(msg.senderId)))
  )
    return;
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
      CREATE TABLE IF NOT EXISTS identities (bot TEXT PRIMARY KEY REFERENCES bots ON DELETE CASCADE,channel TEXT NOT NULL,remote TEXT NOT NULL,UNIQUE(channel,remote));
      CREATE TABLE IF NOT EXISTS discoveries (bot TEXT REFERENCES bots ON DELETE CASCADE,chat TEXT,sender TEXT,name TEXT,seen INTEGER,PRIMARY KEY(bot,chat,sender));
      CREATE TABLE IF NOT EXISTS bindings (bot TEXT REFERENCES bots ON DELETE CASCADE,scope TEXT,destination TEXT,key TEXT UNIQUE,target TEXT,shared INTEGER,PRIMARY KEY(bot,scope));
      CREATE TABLE IF NOT EXISTS jobs (seq INTEGER PRIMARY KEY,bot TEXT REFERENCES bots ON DELETE CASCADE,receipt TEXT, data TEXT, UNIQUE(bot,receipt));
      CREATE TABLE IF NOT EXISTS deliveries (seq INTEGER PRIMARY KEY REFERENCES jobs ON DELETE CASCADE,summary TEXT NOT NULL);
    `);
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
  list(): PublicConnection[] {
    return (
      this.db
        .prepare(
          'SELECT spec,owner,revision,credentials IS NOT NULL AS hasCredentials FROM bots ORDER BY rowid',
        )
        .all() as unknown as BotRow[]
    ).map((row) => {
      const spec = connection.parse(JSON.parse(row.spec));
      return {
        ...spec,
        revision: row.revision,
        owner: row.owner,
        hasCredentials: !!row.hasCredentials,
        status: spec.enabled ? 'connecting' : 'disabled',
      };
    });
  }
  credentials(id: string): Credentials | undefined {
    const raw = this.db.prepare('SELECT credentials FROM bots WHERE id=?').get(id)?.credentials;
    return typeof raw === 'string' ? JSON.parse(raw) : undefined;
  }
  save(
    input: Connection,
    credentials?: Credentials,
    expectedRevision?: string | null,
    verifiedIdentity?: string,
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
      if (old && JSON.parse(old.spec).channel !== config.channel)
        throw new Error('已有连接的渠道不能更改。');
      const existing = this.credentials(config.id);
      const updated = credentials ?? existing;
      if (
        updated &&
        (channelFields[config.channel].some((f) => !updated[f.key]?.trim()) ||
          Object.keys(updated).some((key) => !channelFields[config.channel].some((f) => f.key === key)))
      )
        throw new Error('请填写该机器人的完整凭据。');
      if (!updated && config.enabled) throw new Error('启用连接前需录入凭据。');
      const identityField =
        config.channel === 'feishu' ? 'appId' : config.channel === 'dingtalk' ? 'clientId' : 'token';
      if (updated) {
        if (existing && existing[identityField] !== updated[identityField]) {
          if (
            identityField !== 'token' ||
            !verifiedIdentity ||
            this.remoteIdentity(config.id) !== verifiedIdentity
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
      if (old) this.releaseChangedBindings(config);
    });
  }
  private releaseChangedBindings(config: Connection) {
    const rows = this.db.prepare('SELECT scope,destination FROM bindings WHERE bot=?').all(config.id);
    for (const row of rows) {
      const [kind, who, thread] = JSON.parse(String(row.scope));
      const override = config.groups.find((g) => g.chatId === who);
      const route =
        kind === 'dm'
          ? (config.dmOverrides.find((d) => d.senderId === who)?.route ?? config.route)
          : override && (override.route ?? config.route);
      if (!route || identity(route) !== row.destination || (thread && !override?.separateThreads)) {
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
  accept(bot: string, message: Incoming): 'paired' | 'queued' | undefined {
    return this.atomic(() => {
      const row = this.row(bot);
      if (!row) return;
      const config = connection.parse(JSON.parse(row.spec));
      if (!config.enabled) return;
      if (message.kind === 'dm' && /^PC-[0-9A-F]{18}$/i.test(message.text.trim())) {
        const result = this.db
          .prepare(
            'UPDATE bots SET owner=?,pair_hash=NULL,expires=NULL WHERE id=? AND owner IS NULL AND pair_hash=? AND expires>?',
          )
          .run(message.senderId, bot, digest(message.text.trim().toUpperCase()), Date.now());
        return result.changes ? 'paired' : undefined;
      }
      if (message.kind === 'group' && message.mentioned && row.owner) {
        this.db
          .prepare('INSERT OR REPLACE INTO discoveries(bot,chat,sender,name,seen) VALUES(?,?,?,?,?)')
          .run(bot, message.chatId, message.senderId, message.chatName ?? message.chatId, Date.now());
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
  current(job: Job) {
    const row = this.row(job.bot);
    if (!row) return false;
    const dest = destination(connection.parse(JSON.parse(row.spec)), row.owner, job.message);
    return dest?.scope === job.scope && identity(dest.route) === identity(job.route);
  }
  binding(job: Job): Binding {
    const dest = identity(job.route);
    const row = this.db
      .prepare('SELECT key,target,destination FROM bindings WHERE bot=? AND scope=?')
      .get(job.bot, job.scope);
    if (row?.destination === dest)
      return { key: String(row.key), previous: row.target ? JSON.parse(String(row.target)) : undefined };
    const key = randomUUID();
    this.db
      .prepare('INSERT OR REPLACE INTO bindings(bot,scope,destination,key) VALUES(?,?,?,?)')
      .run(job.bot, job.scope, dest, key);
    return { key };
  }
  bind(job: Job, key: string, target: BoundAgent) {
    this.atomic(() => {
      const shared = job.route.kind === 'agent' && job.route.share;
      for (const other of this.db
        .prepare("SELECT key,shared FROM bindings WHERE json_extract(target,'$.agentId')=? AND key<>?")
        .all(target.agentId, key))
        if (!shared || !other.shared)
          throw new ActionError('目标聊天已被其他会话使用，请为所有绑定显式开启共享。');
      if (
        !this.db
          .prepare('UPDATE bindings SET target=?,shared=? WHERE key=?')
          .run(JSON.stringify(target), +shared, key).changes
      )
        throw new ActionError('消息去向已改变。');
      job.target = target;
      this.update(job);
    });
  }
  update(job: Job) {
    this.db
      .prepare('UPDATE jobs SET data=? WHERE seq=? AND data IS NOT NULL')
      .run(JSON.stringify(job), job.seq);
  }
  finish(job: Job, delivered = false) {
    this.atomic(() => {
      if (delivered) {
        const summary = {
          kind: job.message.kind,
          thread: !!job.message.threadId,
          scope: digest(job.scope).slice(0, 12),
          route: job.route.kind,
          agent: job.target ? digest(job.target.agentId).slice(0, 12) : null,
          workspace: job.target ? digest(job.target.workspaceId).slice(0, 12) : null,
          startedAt: job.startedAt,
          answeredAt: job.answeredAt,
          deliveredAt: Date.now(),
          failed: !!job.failed,
        };
        this.db
          .prepare('INSERT OR REPLACE INTO deliveries(seq,summary) SELECT seq,? FROM jobs WHERE seq=?')
          .run(JSON.stringify(summary), job.seq);
      }
      this.db.prepare('UPDATE jobs SET data=NULL WHERE seq=?').run(job.seq);
    });
  }
}
