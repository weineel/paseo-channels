import { setTimeout, setInterval, clearInterval, clearTimeout } from 'node:timers';
import { ActionError } from './errors.ts';
import type { Channel, ChannelAdapter, Credentials, Transport } from '../shared/channel.ts';
import type { Connection, PublicConnection, Route } from '../shared/model.ts';
import { Store, type BoundAgent, type Job } from './store.ts';

interface Host {
  resolve(route: Route, title: string, key: string, previous?: BoundAgent): Promise<BoundAgent>;
  run(
    agentId: string,
    messageId: string,
    text: string,
    recovering: boolean,
  ): Promise<{ text: string; permission?: boolean }>;
}
interface Live {
  transport: Transport;
  status: PublicConnection['status'];
  retry?: ReturnType<typeof setTimeout>;
}
export class Bridge {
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
    return this.store.list().map((c) => ({ ...c, status: this.live.get(c.id)?.status ?? c.status }));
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
    let identity: string | undefined;
    if (current?.token && credentials?.token && credentials.token !== current.token) {
      const identify = this.adapters[c.channel].identify;
      if (!identify) throw new Error('当前渠道无法验证新凭据对应的机器人。');
      identity = await identify(credentials);
      if (!this.store.remoteIdentity(c.id)) {
        const prior = await identify(current);
        this.store.identify(c.id, c.channel, prior);
      }
    }
    this.store.save(c, credentials, expectedRevision, identity);
    if (!c.enabled || credentials) await this.disconnect(c.id);
    const latest = this.store.list().find((item) => item.id === c.id);
    if (latest?.enabled && !this.live.has(c.id)) this.connect(latest);
    this.wake();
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
    const transport = this.adapters[c.channel].create(
      credentials,
      async (m) => {
        if (!current()) return;
        const result = this.store.accept(c.id, m);
        if (result === 'paired')
          await transport.reply(m, '配对成功。现在可以在 Paseo 设置页为该连接选择消息去向。');
        if (result === 'queued') this.wake();
      },
      (status) => changed(status),
      (remote) => {
        if (current()) this.store.identify(c.id, c.channel, remote);
      },
    );
    const entry: Live = { transport, status: 'connecting' };
    this.live.set(c.id, entry);
    const changed = (status: Live['status']) => {
      if (!current()) return;
      entry.status = status;
      if (status === 'error') {
        if (entry.retry) return;
        entry.retry = setTimeout(async () => {
          if (!current()) return;
          await this.disconnect(c.id);
          if (this.stopped) return;
          const latest = this.store.list().find((item) => item.id === c.id);
          if (latest?.enabled) this.connect(latest);
        }, 15000);
      } else {
        clearTimeout(entry.retry);
        entry.retry = undefined;
        if (status === 'online') this.wake();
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
  private async dispatch() {
    const reserved = new Set<string>();
    for (const job of this.store.pending()) {
      if (this.stopped) return;
      const live = this.live.get(job.bot);
      if (!this.store.current(job)) {
        this.store.finish(job);
        continue;
      }
      if (!live || live.status !== 'online') {
        const agent =
          job.target?.agentId ?? (job.route.kind === 'agent' ? job.route.agentId : undefined);
        if (agent) reserved.add(agent);
        continue;
      }
      if (!job.target && !job.answer && (this.waiting.get(job.seq) ?? 0) <= Date.now()) {
        const binding = this.store.binding(job);
        try {
          const target = await this.host.resolve(job.route, job.title, binding.key, binding.previous);
          if (this.stopped) return;
          if (!this.store.current(job)) {
            this.store.finish(job);
            continue;
          }
          this.store.bind(job, binding.key, target);
        } catch (error) {
          if (this.stopped) return;
          if (error instanceof ActionError) {
            job.failed = true;
            job.answer = error.publicMessage;
            this.store.update(job);
          } else this.waiting.set(job.seq, Date.now() + 5000);
        }
      }
      const agent =
        job.target?.agentId ?? (job.route.kind === 'agent' ? job.route.agentId : 'pending:' + job.scope);
      if (!job.target && !job.answer) {
        reserved.add(agent);
        continue;
      }
      if (reserved.has(agent)) continue;
      reserved.add(agent);
      if (this.active.has(agent) || (this.waiting.get(job.seq) ?? 0) > Date.now()) continue;
      const work = this.run(job, agent, live.transport)
        .catch(() => {
          this.waiting.set(job.seq, Date.now() + 15000);
        })
        .finally(() => {
          this.active.delete(agent);
          this.wake();
        });
      this.active.set(agent, work);
    }
  }
  private async run(job: Job, agent: string, transport: Transport) {
    const reply = (text: string) =>
      transport.reply(job.message, text, {
        sent: job.sentChunks ?? 0,
        confirm: (count) => {
          job.sentChunks = count;
          this.store.update(job);
        },
      });
    if (!job.notified && job.answer === undefined) {
      await reply('已收到，正在处理。');
      job.sentChunks = 0;
      job.notified = true;
      this.store.update(job);
    }
    if (this.stopped || !this.store.current(job)) return;
    if (job.answer === undefined) {
      const recovering = job.started;
      job.started = true;
      job.startedAt ??= Date.now();
      this.store.update(job);
      let result;
      try {
        result = await this.host.run(agent, job.key, job.message.text, recovering);
      } catch (error) {
        if (!(error instanceof ActionError)) throw error;
        job.failed = true;
        result = { text: error.publicMessage };
      }
      if (this.stopped || !this.store.current(job)) return;
      if (result.permission) {
        if (!job.permission) {
          await reply('这项操作需要批准，请在 Paseo 中处理。');
          job.sentChunks = 0;
          job.permission = true;
          this.store.update(job);
        }
        this.waiting.set(job.seq, Date.now() + 4000);
        return;
      }
      job.answer = result.text;
      job.answeredAt = Date.now();
      this.store.update(job);
    }
    await reply(job.answer || '本轮已完成。');
    this.store.finish(job, true);
    this.waiting.delete(job.seq);
  }
}
