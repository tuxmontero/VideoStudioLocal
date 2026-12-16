import type { EncoderLane, Job, JobType } from '@videostudio/shared';
import type { Logger } from 'pino';
import type { JobsRepo } from '../db/jobs.js';
import { HttpError } from '../http-error.js';
import type { EventHub } from '../ws/hub.js';
import type { PlanDecision } from './encoder-plan.js';
import type { ProcessControls } from './ffmpeg-runner.js';

export interface JobContext {
  job: Job;
  signal: AbortSignal;
  /** 0-100, ya troceado por etapas. */
  progress: (percent: number, stage: string) => void;
  /** `null` en trabajos que no codifican vídeo (por ejemplo `detect_silence`). */
  decision: PlanDecision | null;
  /** Libera el carril reservado; idempotente. */
  releaseLane: () => void;
  /**
   * El handler entrega aquí el proceso en curso. Si el job se pausó entre
   * etapas, el proceso se congela en cuanto nace.
   */
  registerProcess: (controls: ProcessControls | null) => void;
}

export type JobHandler = (context: JobContext) => Promise<void>;

/** Exige carril: solo para handlers que codifican vídeo. */
export function requireLane(context: JobContext): PlanDecision {
  if (!context.decision) {
    throw new Error('Este trabajo necesita un carril de encoder y no lo tiene.');
  }
  return context.decision;
}

interface JobRunnerDeps {
  repo: JobsRepo;
  hub: EventHub;
  logger: Logger;
  handlers: Partial<Record<JobType, JobHandler>>;
  /** Decide si el job puede arrancar ahora (y con qué carril, si necesita). */
  planStart: (
    job: Job,
  ) => { ok: true; decision: PlanDecision | null } | { ok: false; reason: string; detail: string };
  tryAcquire: (lane: EncoderLane) => (() => void) | null;
  maxConcurrent: () => number;
  /** Por defecto todo se pausa; los flujos HTTP (transcripción) no. */
  pausable?: (job: Job) => boolean;
}

interface RunningEntry {
  type: JobType;
  controller: AbortController;
  release: () => void;
  paused: boolean;
  controls: ProcessControls | null;
}

type PauseOutcome = { status: 'paused' };
type ResumeOutcome = { status: 'running' | 'queued' };

const TICK_MS = 2000;
const PROGRESS_THROTTLE_MS = 400;

/**
 * Cola de trabajos en SQLite. Un solo proceso Node reparte los jobs: el estado
 * vive en la base (sobrevive a reinicios) y el progreso real se emite por WS.
 * Pausar no cancela: congela el proceso (`SIGSTOP`) y conserva el trabajo hecho.
 */
export class JobRunner {
  private readonly running = new Map<string, RunningEntry>();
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
      // Si estaba pausado, FfmpegRunner hace SIGCONT antes de SIGTERM.
      active.controller.abort();
      return { status: 'cancelling' };
    }

    const job = this.deps.repo.byId(id);
    if (!job) throw new HttpError(404, 'Job no encontrado.');
    if (job.status === 'queued' || job.status === 'paused') {
      this.deps.repo.finish(id, 'cancelled');
      this.broadcastFinished(id);
      return { status: 'cancelled' };
    }
    throw new HttpError(409, `No se puede cancelar un job en estado ${job.status}.`);
  }

  /** running|queued → paused. */
  pause(id: string): PauseOutcome {
    const job = this.deps.repo.byId(id);
    if (!job) throw new HttpError(404, 'Job no encontrado.');
    if (this.deps.pausable && !this.deps.pausable(job)) {
      throw new HttpError(409, 'Este trabajo no se puede pausar; cancélalo si necesitas pararlo.');
    }

    const entry = this.running.get(id);
    if (entry) {
      if (entry.paused) return { status: 'paused' };
      if (!this.deps.repo.pause(id)) {
        throw new HttpError(409, `No se puede pausar un job en estado ${job.status}.`);
      }
      entry.paused = true;
      entry.controls?.pause();
      this.deps.logger.info({ jobId: id }, 'job pausado');
      this.broadcastState(id, 'job.paused', 'paused');
      return { status: 'paused' };
    }

    if (job.status !== 'queued') {
      throw new HttpError(409, `No se puede pausar un job en estado ${job.status}.`);
    }
    if (!this.deps.repo.pause(id)) {
      throw new HttpError(409, 'No se pudo pausar el job.');
    }
    this.broadcastState(id, 'job.paused', 'paused');
    return { status: 'paused' };
  }

  /** paused → running (tenía proceso) | queued (esperaba turno). */
  resume(id: string): ResumeOutcome {
    const job = this.deps.repo.byId(id);
    if (!job) throw new HttpError(404, 'Job no encontrado.');
    if (job.status !== 'paused') {
      throw new HttpError(409, `No se puede reanudar un job en estado ${job.status}.`);
    }

    const entry = this.running.get(id);
    if (entry) {
      entry.paused = false;
      entry.controls?.resume();
      this.deps.repo.resume(id, 'running');
      this.deps.logger.info({ jobId: id }, 'job reanudado');
      this.broadcastState(id, 'job.resumed', 'running');
      return { status: 'running' };
    }

    this.deps.repo.resume(id, 'queued');
    this.broadcastState(id, 'job.resumed', 'queued');
    this.kick();
    return { status: 'queued' };
  }

  /** Jobs de un tipo que están en marcha ahora mismo (gating de GPU). */
  activeType(type: JobType): number {
    let count = 0;
    for (const entry of this.running.values()) {
      if (entry.type === type) count += 1;
    }
    return count;
  }

  private broadcastState(id: string, type: string, status: string): void {
    this.deps.hub.broadcast({ topic: 'jobs', type, payload: { jobId: id, status } });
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

      let release = (): void => undefined;
      if (plan.decision) {
        const acquired = this.deps.tryAcquire(plan.decision.lane);
        if (!acquired) continue;
        release = acquired;
      }

      this.startJob(job, plan.decision, release, handler);
    }

    this.scheduleNext();
  }

  private startJob(
    job: Job,
    decision: PlanDecision | null,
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
    const entry: RunningEntry = {
      type: job.type,
      controller,
      release: releaseOnce,
      paused: false,
      controls: null,
    };
    this.running.set(job.id, entry);

    this.deps.repo.markRunning(job.id, decision?.lane ?? null);
    this.deps.logger.info({ jobId: job.id, lane: decision?.lane ?? null }, 'job iniciado');
    this.deps.hub.broadcast({
      topic: 'jobs',
      type: 'job.started',
      payload: { jobId: job.id, lane: decision?.lane ?? null, reason: decision?.reason ?? null },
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
        payload: { jobId: job.id, progress: percent, stage, lane: decision?.lane ?? null },
      });
    };

    const registerProcess = (controls: ProcessControls | null): void => {
      entry.controls = controls;
      // Pausa pedida entre etapas: se congela en cuanto el proceso existe.
      if (entry.paused) controls?.pause();
    };

    void handler({
      job,
      signal: controller.signal,
      progress,
      decision,
      releaseLane: releaseOnce,
      registerProcess,
    })
      .then(() => this.settle(job.id, 'done'))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.settle(job.id, controller.signal.aborted ? 'cancelled' : 'error', message);
      });
  }

  private settle(
    id: string,
    status: 'done' | 'error' | 'cancelled',
    error: string | null = null,
  ): void {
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