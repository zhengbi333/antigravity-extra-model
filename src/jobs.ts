import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export class Activity {
  readonly start = Date.now();
  events = 0;
  bytes = 0;
  outputChars = 0;
  firstEventMs?: number;
  lastEvent?: number;
  finishReason?: string;
  cachedTokens?: number;
  end?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled' = 'running';
  constructor(readonly model: string, readonly signal: AbortSignal) {}
  event(data: string) {
    this.lastEvent = Date.now();
    this.firstEventMs ??= this.lastEvent - this.start;
    this.events++;
    this.bytes += Buffer.byteLength(data);
  }
  view() {
    const now = this.end ?? Date.now();
    return { model: this.model, status: this.status, elapsedMs: now - this.start,
      events: this.events, bytes: this.bytes, outputChars: this.outputChars,
      firstEventMs: this.firstEventMs, lastEventAgeMs: this.lastEvent && now - this.lastEvent,
      finishReason: this.finishReason, cachedTokens: this.cachedTokens };
  }
}

// Per-request context also covers compatibility retries and image downloads.
export const activity = new AsyncLocalStorage<Activity>();
export function recordText(parts: string[], text: string) {
  const current = activity.getStore();
  if (current) current.outputChars += text.length;
  parts.push(text);
}

type Reply = { isError?: boolean; content: { text: string }[] };
class Job {
  readonly controller = new AbortController();
  readonly stats: Activity;
  done!: Promise<void>;
  text = '';
  constructor(model: string) { this.stats = new Activity(model, this.controller.signal); }
  finish(status: 'completed' | 'failed' | 'cancelled', text: string) {
    if (this.stats.status !== 'running') return;
    this.stats.end = Date.now();
    this.stats.status = status;
    this.text = text;
  }
  cancel() {
    if (this.stats.status !== 'running') return;
    this.finish('cancelled', '');
    this.controller.abort();
  }
  async wait(seconds: number, signal: AbortSignal) {
    if (!seconds || this.stats.status !== 'running') return;
    const stop = new AbortController();
    try {
      await Promise.race([this.done, delay(seconds * 1000, undefined,
        { signal: AbortSignal.any([stop.signal, signal]) })]);
    } finally { stop.abort(); }
  }
  page(offset: number, limit: number) {
    if (this.stats.status !== 'completed') throw new Error(`Job ${this.stats.status}`);
    if (offset > this.text.length) throw new Error('Invalid offset');
    let end = Math.min(this.text.length, offset + limit);
    if (end < this.text.length && /[\uD800-\uDBFF]/.test(this.text[end - 1])) end++;
    return { status: this.stats.status, text: this.text.slice(offset, end),
      nextOffset: end < this.text.length ? end : null, totalChars: this.text.length };
  }
}

export class JobStore {
  private jobs = new Map<string, Job>();
  private recent: Activity[] = [];
  private prune() {
    const cutoff = Date.now() - 3600_000;
    for (const [id, job] of this.jobs) if ((job.stats.end ?? Infinity) <= cutoff) this.jobs.delete(id);
    this.recent = this.recent.filter(a => (a.end ?? Infinity) > cutoff);
  }
  constructor() { setInterval(() => this.prune(), 60_000).unref(); }
  track(stats: Activity) {
    this.recent.unshift(stats);
    this.recent.splice(50);
  }
  views() { this.prune(); return this.recent.map(a => a.view()); }
  submit(model: string, run: (stats: Activity) => Promise<Reply>) {
    this.prune();
    if ([...this.jobs.values()].filter(j => !j.stats.end).length >= 4) throw new Error('Four active jobs; wait for a free slot.');
    if (this.jobs.size >= 32) {
      const oldest = [...this.jobs].filter(([, j]) => j.stats.end).sort((a,b) => a[1].stats.end! - b[1].stats.end!)[0];
      this.jobs.delete(oldest[0]);
    }
    const jobId = randomUUID();
    const job = new Job(model);
    this.jobs.set(jobId, job);
    job.done = run(job.stats).then(reply => {
      const text = reply.content[0]?.text ?? '';
      if (text.length > 4_000_000) job.finish('failed', 'Result exceeds 4M characters; split the task.');
      else job.finish(reply.isError ? 'failed' : 'completed', text);
    }).catch(() => job.finish('failed', 'Job execution failed'));
    return { jobId, status: 'running' };
  }
  get(id: string) { this.prune(); return this.jobs.get(id); }
  close() { for (const job of this.jobs.values()) job.cancel(); }
}
