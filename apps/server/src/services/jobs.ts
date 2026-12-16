import type { EncoderLane, Job, JobType } from '@videostudio/shared';
import type { Logger } from 'pino';
import type { JobsRepo } from '../db/jobs.js';
import { HttpError } from '../http-error.js';
import type { EventHub } from '../ws/hub.js';
import type { PlanDecision } from './encoder-plan.js';

export interface JobContext {
  job: Job;
  signal: AbortSignal;
  /** 0-100, ya troceado por etapas. */
  progress: (percent: number, stage: string) => void;
  /** Carril reservado por el runner para la etapa principal. */
  decision: PlanDecision;
  /** Libera el carril reservado; idempotente. */
  releaseLane: () => void;
}

export type JobHandler = (context: JobContext) => Promise<void>;

interface JobRunnerDeps {
  repo: JobsRepo;
  hub: EventHub;
  logger: Logger;
  handlers: Partial<Record<JobType, JobHandler>>;
  /** Decide si el job puede arrancar ahora (y con qué carril). */
  planStart: (job: Job) => { ok: true; decision: PlanDecision } | { ok: false; reason: string; detail: string };
  tryAcquire: (lane: EncoderLane) => (() => void) | null;
  maxConcurrent: () => number;
}

const TICK_MS = 2000;
const PROGRESS_THROTTLE_MS = 400;

/**
 * Cola de trabajos en SQLite. Un solo proceso Node reparte los jobs: el estado
 * vive en la base (sobrevive a reinicios) y el progreso real se emite por WS.
 */
export class JobRunner {
  private readonly running = new Map<
    string,
    { controller: AbortController; release: () => void }
  >();
  private readonly lastProgress = new Map<string, { at: number; value: number }>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly deps: JobRunnerDeps) {}

  start(): void {
    const recovered = this.deps.repo.markOrphansInterrupted();
    if (recovered > 0) {
      this.deps.logger.warn({ recovered }, 'jobs interrumpidos por reinicio marcados');
    }
    this.kick();
  }

  shutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const entry of this.running.values()) entry.controller.abort();
  }

  /** Avisa de que hay trabajo nuevo (tras insertar en la cola). */
  notifyNewJob(): void {
    this.deps.hub.broadcast({ topic: 'jobs', type: 'job.queued', payload: null });
    this.kick();
  }

  cancel(id: string): { status: 'cancelling' | 'cancelled' } {
    const active = this.running.get(id);
    if (active) {
      active.controller.abort();
      return { status: 'cancelling' };
    }

    const job = this.deps.repo.byId(id);
    if (!job) throw new HttpError(404, 'Job no encontrado.');
    if (job.status === 'queued') {
      this.deps.repo.finish(id, 'cancelled');
      this.broadcastFinished(id);
      return { status: 'cancelled' };
    }
    throw new HttpError(409, `No se puede cancelar un job en estado ${job.status}.`);
  }

  private kick(): void {
    if (this.stopped) return;
    const max = Math.max(this.deps.maxConcurrent(), 1);
    const attempted = new Set<string>();

    for (const job of this.deps.repo.queued(50)) {
      if (this.running.size >= max) break;
      if (attempted.has(job.id)) continue;
      attempted.add(job.id);

      const handler = this.deps.handlers[job.type];
      if (!handler) {
        this.deps.repo.finish(job.id, 'error', `Tipo de job no soportado: ${job.type}`);
        this.broadcastFinished(job.id);
        continue;
      }

      const plan = this.deps.planStart(job);
      if (!plan.ok) {
        if (plan.reason === 'lanes-busy') continue;
        this.deps.repo.finish(job.id, 'error', plan.detail);
        this.broadcastFinished(job.id);
        continue;
      }

      const release = this.deps.tryAcquire(plan.decision.lane);
      if (!release) continue;

      this.startJob(job, plan.decision, release, handler);
    }

    this.scheduleNext();
  }

  private startJob(
    job: Job,
    decision: PlanDecision,
    release: () => void,
    handler: JobHandler,
  ): void {
    let released = false;
    const releaseOnce = (): void => {
      if (released) return;
      released = true;
      release();
    };

    const controller = new AbortController();
    this.running.set(job.id, { controller, release: releaseOnce });
    this.deps.repo.markRunning(job.id, decision.lane);
    this.deps.logger.info({ jobId: job.id, lane: decision.lane }, 'job iniciado');
    this.deps.hub.broadcast({
      topic: 'jobs',
      type: 'job.started',
      payload: { jobId: job.id, lane: decision.lane, reason: decision.reason },
    });

    const progress = (percent: number, stage: string): void => {
      const previous = this.lastProgress.get(job.id);
      const now = Date.now();
      if (
        previous &&
        percent < 100 &&
        now - previous.at < PROGRESS_THROTTLE_MS &&
        Math.abs(percent - previous.value) < 1
      ) {
        return;
      }
      this.lastProgress.set(job.id, { at: now, value: percent });
      this.deps.repo.updateProgress(job.id, percent, stage);
      this.deps.hub.broadcast({
        topic: 'jobs',
        type: 'job.progress',
        payload: { jobId: job.id, progress: percent, stage, lane: decision.lane },
      });
    };

    void handler({ job, signal: controller.signal, progress, decision, releaseLane: releaseOnce })
      .then(() => this.settle(job.id, 'done'))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.settle(job.id, controller.signal.aborted ? 'cancelled' : 'error', message);
      });
  }

  private settle(id: string, status: 'done' | 'error' | 'cancelled', error: string | null = null): void {
    const entry = this.running.get(id);
    this.running.delete(id);
    this.lastProgress.delete(id);

    try {
      this.deps.repo.finish(id, status, error);
    } catch (repoError) {
      this.deps.logger.error({ jobId: id, error: String(repoError) }, 'no se pudo cerrar el job');
    }
    entry?.release();

    if (status === 'error') {
      this.deps.logger.warn({ jobId: id, error }, 'job fallido');
    } else {
      this.deps.logger.info({ jobId: id, status }, 'job terminado');
    }

    this.broadcastFinished(id, error);
    this.kick();
  }

  private broadcastFinished(id: string, error: string | null = null): void {
    const job = this.deps.repo.byId(id);
    this.deps.hub.broadcast({
      topic: 'jobs',
      type: 'job.finished',
      payload: { jobId: id, status: job?.status ?? null, error, progress: job?.progress ?? null },
    });
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    if (this.deps.repo.queued(1).length === 0 && this.running.size === 0) {
      this.timer = null;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.kick();
    }, TICK_MS);
    this.timer.unref();
  }
}