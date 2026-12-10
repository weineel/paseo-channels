import { createHash } from 'node:crypto';
import type { ProgressTimelineItem, ProgressToolCalls, ProgressView, ReplyReceipt, Transport } from '../shared/channel.ts';
import { defaultFeedbackSettings, type Connection } from '../shared/model.ts';
import type { Job, Store } from './store.ts';
import { restoreToolProgress } from './tool-progress.ts';

export type ProgressStage = '已接收' | '执行中' | '等待批准' | '已完成' | '已取消' | '失败';
export interface JobProgress {
  stages: ProgressStage[];
  tools: string;
  toolCalls?: ProgressToolCalls;
  timeline?: ProgressTimelineItem[];
  receipt?: ReplyReceipt;
  published?: string;
  finalDelivery?: 'inline' | 'reply';
  finalAttempts?: number;
  closed?: boolean;
  closeAttempts?: number;
}

export function progressView(progress: JobProgress): ProgressView {
  return {
    title: progress.stages.at(-1) ?? '已接收',
    details: [progress.stages.join(' → '), progress.tools].filter(Boolean).join('\n'),
    ...(progress.toolCalls && { toolCalls: progress.toolCalls }),
  };
}

function progressVersion(view: ProgressView) {
  if (view.timeline?.length) return createHash('sha256').update(JSON.stringify(view)).digest('hex');
  return view.toolCalls ? JSON.stringify([view.details, view.toolCalls]) : view.details;
}

// All changes to one job run serially under the bridge's agent reservation.
export class RunProgress {
  private lastTyping = 0;
  private timeline?: ProgressTimelineItem[];
  constructor(
    private job: Job,
    private transport: Transport,
    private store: Store,
    private settings: Pick<Connection, 'channel' | 'progressDetail' | 'answerPlacement' | 'cardTemplateId'>,
    private assertCurrent: () => void,
  ) {
    const progress = job.progress;
    if (
      settings.channel === 'feishu' && this.detail === 'tools' &&
      progress?.tools && !progress.toolCalls
    ) progress.toolCalls = restoreToolProgress(progress.tools);
  }

  private get detail() {
    return this.settings.progressDetail ?? defaultFeedbackSettings.progressDetail;
  }

  private async typing() {
    if (!this.transport.typing || Date.now() - this.lastTyping < 4000) return;
    this.assertCurrent();
    this.lastTyping = Date.now();
    await this.transport.typing(this.job.message).catch(() => {});
  }

  async start() {
    const progress = (this.job.progress ??= { stages: ['已接收'], tools: '' });
    if (progress.receipt) return true;
    const view = progressView(progress);
    this.assertCurrent();
    progress.receipt = await this.transport
      .startProgress?.(this.job.message, view, this.settings.cardTemplateId)
      .catch(() => undefined);
    if (progress.receipt) progress.published = progressVersion(view);
    this.store.update(this.job);
    return !!progress.receipt;
  }

  async observe(
    stage: '执行中' | '等待批准' | undefined,
    tools?: string,
    toolCalls?: ProgressToolCalls,
    timeline?: ProgressTimelineItem[],
  ) {
    const progress = this.job.progress;
    if (!progress?.receipt || !this.transport.updateProgress) return;
    const detail = this.detail;
    if (tools !== undefined) progress.tools = detail === 'tools' ? tools : '';
    if (toolCalls !== undefined) progress.toolCalls = detail === 'tools' ? toolCalls : undefined;
    if (timeline) this.timeline = timeline;
    // Persist the final snapshot with the answer so an interrupted edit can be retried.
    if (!stage) {
      if (timeline) progress.timeline = timeline;
      return;
    }
    if (stage === '执行中') await this.typing();
    if (progress.stages.at(-1) !== stage) {
      progress.stages.push(stage);
      progress.stages = progress.stages.slice(-16);
    }
    const view: ProgressView = { ...progressView(progress), ...(this.timeline?.length && { timeline: this.timeline }) };
    const version = progressVersion(view);
    if (version === progress.published) return;
    this.assertCurrent();
    const sent = await this.transport
      .updateProgress(this.job.message, progress.receipt, view)
      .catch(() => false);
    if (sent) progress.published = version;
    this.store.update(this.job);
  }

  private finalView(progress: JobProgress, answer: string): ProgressView {
    const view = progressView(progress);
    const timeline = this.job.failed ? undefined : progress.timeline;
    const finalText = timeline?.findLastIndex((item) => item.type === 'text') ?? -1;
    if (!timeline || finalText < 0) return { ...view, answer };
    // Delivery can add a workspace notice. Use the completed reply in the same text position.
    return {
      ...view,
      timeline: timeline.map((item, index) => index === finalText ? { type: 'text', text: answer } : item),
    };
  }

  // true means the complete answer was confirmed in the original progress message.
  async finish(answer: string) {
    const progress = this.job.progress;
    if (!progress?.receipt || !this.transport.updateProgress) return false;
    if (progress.finalDelivery) return progress.finalDelivery === 'inline';
    const stage = this.job.canceled ? '已取消' : this.job.failed ? '失败' : '已完成';
    if (progress.stages.at(-1) !== stage) progress.stages.push(stage);
    const placement = this.settings.answerPlacement ?? defaultFeedbackSettings.answerPlacement;
    if (placement === 'progress' && !this.job.sentChunks) {
      this.assertCurrent();
      let inline = false;
      try {
        inline = await this.transport.updateProgress(this.job.message, progress.receipt, this.finalView(progress, answer));
      } catch (error) {
        // Retrying an edit to the same message is safe even if the first response was lost.
        progress.finalAttempts = (progress.finalAttempts ?? 0) + 1;
        this.store.update(this.job);
        if (progress.finalAttempts < 3) throw error;
      }
      if (inline) {
        progress.finalDelivery = 'inline';
        (this.job.receipts ??= {}).answer = progress.receipt;
        this.store.update(this.job);
        return true;
      }
    }
    progress.finalDelivery = 'reply';
    this.store.update(this.job);
    return false;
  }

  async closeAfterReply() {
    const progress = this.job.progress;
    if (
      progress?.finalDelivery !== 'reply' ||
      !progress.receipt ||
      progress.closed ||
      !this.transport.updateProgress
    )
      return;
    this.assertCurrent();
    try {
      progress.closed = await this.transport.updateProgress(
        this.job.message,
        progress.receipt,
        progressView(progress),
      );
      if (!progress.closed) console.warn('[paseo-channel] progress message could not be closed');
    } catch (error) {
      progress.closeAttempts = (progress.closeAttempts ?? 0) + 1;
      this.store.update(this.job);
      if (progress.closeAttempts < 3) throw error;
      console.warn('[paseo-channel] failed to close progress message');
    }
  }
}
