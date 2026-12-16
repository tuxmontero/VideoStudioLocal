import type { Job, JobStatus, JobType } from '@videostudio/shared';
import type { Db } from './client.js';

interface JobRow {
  id: string;
  type: JobType;
  video_id: string | null;
  status: JobStatus;
  lane: string | null;
  progress: number;
  stage: string | null;
  error: string | null;
  payload_json: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  paused_at: number | null;
}

const mapJob = (row: JobRow): Job => ({
  id: row.id,
  type: row.type,
  videoId: row.video_id,
  status: row.status,
  lane: row.lane,
  progress: row.progress,
  stage: row.stage,
  error: row.error,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  pausedAt: row.paused_at,
});

export interface JobListOptions {
  page: number;
  pageSize: number;
  status?: JobStatus;
  type?: JobType;
}

export interface JobsRepo {
  insert(job: { id: string; type: JobType; videoId: string | null; payloadJson?: string | null }): Job;
  byId(id: string): Job | null;
  list(options: JobListOptions): { data: Job[]; total: number };
  /** Jobs en `queued`, del más antiguo al más nuevo. */
  queued(limit?: number): Job[];
  /** Job en queued/running/paused de ese tipo y vídeo, si existe. */
  activeFor(type: JobType, videoId: string): Job | null;
  markRunning(id: string, lane: string | null): void;
  updateProgress(id: string, progress: number, stage: string | null): void;
  finish(
    id: string,
    status: Exclude<JobStatus, 'queued' | 'running' | 'paused'>,
    error?: string | null,
  ): void;
  /** Datos de entrada del job (payload_json sin parsear). */
  payload(id: string): string | null;
  /** running|queued → paused. Devuelve false si el estado no lo permite. */
  pause(id: string): boolean;
  /** paused → running|queued. Devuelve false si no estaba pausado. */
  resume(id: string, next: 'running' | 'queued'): boolean;
  /** Reinicio: lo que estaba en marcha no puede continuar. */
  markOrphansInterrupted(): number;
}

export function createJobsRepo(db: Db): JobsRepo {
  return {
    insert({ id, type, videoId, payloadJson = null }) {
      db.prepare(
        `INSERT INTO jobs (id, type, video_id, status, progress, payload_json, created_at)
         VALUES (?, ?, ?, 'queued', 0, ?, ?)`,
      ).run(id, type, videoId, payloadJson, Date.now());
      const job = this.byId(id);
      if (!job) throw new Error('No se pudo leer el job recién creado.');
      return job;
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
      return row ? mapJob(row) : null;
    },

    list(options) {
      const pageSize = Math.min(Math.max(options.pageSize, 1), 200);
      const page = Math.max(options.page, 1);
      const clauses: string[] = [];
      const params: (string | number)[] = [];
      if (options.status) {
        clauses.push('status = ?');
        params.push(options.status);
      }
      if (options.type) {
        clauses.push('type = ?');
        params.push(options.type);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

      const total = (
        db.prepare(`SELECT COUNT(*) AS total FROM jobs ${where}`).get(...params) as { total: number }
      ).total;

      const rows = db
        .prepare(`SELECT * FROM jobs ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...params, pageSize, (page - 1) * pageSize) as JobRow[];

      return { data: rows.map(mapJob), total };
    },

    queued(limit = 20) {
      return (
        db
          .prepare("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT ?")
          .all(limit) as JobRow[]
      ).map(mapJob);
    },

    activeFor(type, videoId) {
      const row = db
        .prepare(
          `SELECT * FROM jobs WHERE type = ? AND video_id = ?
             AND status IN ('queued', 'running', 'paused')
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(type, videoId) as JobRow | undefined;
      return row ? mapJob(row) : null;
    },

    markRunning(id, lane) {
      db.prepare(
        "UPDATE jobs SET status = 'running', lane = ?, started_at = ?, progress = 0 WHERE id = ?",
      ).run(lane, Date.now(), id);
    },

    updateProgress(id, progress, stage) {
      db.prepare('UPDATE jobs SET progress = ?, stage = ? WHERE id = ? AND status = ?').run(
        Math.min(Math.max(progress, 0), 100),
        stage,
        id,
        'running',
      );
    },

    finish(id, status, error = null) {
      if (status === 'done') {
        db.prepare(
          "UPDATE jobs SET status = 'done', error = NULL, progress = 100, finished_at = ? WHERE id = ?",
        ).run(Date.now(), id);
        return;
      }
      db.prepare('UPDATE jobs SET status = ?, error = ?, finished_at = ? WHERE id = ?').run(
        status,
        error,
        Date.now(),
        id,
      );
    },

    payload(id) {
      const row = db.prepare('SELECT payload_json FROM jobs WHERE id = ?').get(id) as
        | { payload_json: string | null }
        | undefined;
      return row?.payload_json ?? null;
    },

    pause(id) {
      return (
        db
          .prepare(
            `UPDATE jobs SET status = 'paused', paused_at = ?
             WHERE id = ? AND status IN ('running', 'queued')`,
          )
          .run(Date.now(), id).changes > 0
      );
    },

    resume(id, next) {
      return (
        db
          .prepare(
            "UPDATE jobs SET status = ?, paused_at = NULL WHERE id = ? AND status = 'paused'",
          )
          .run(next, id).changes > 0
      );
    },

    markOrphansInterrupted() {
      const now = Date.now();
      // Un job pausado tampoco puede reanudarse: su proceso ya no existe.
      const paused = db
        .prepare(
          `UPDATE jobs SET status = 'interrupted',
             error = COALESCE(error, 'El contenedor se reinició con el job pausado.'),
             finished_at = ?
           WHERE status = 'paused'`,
        )
        .run(now).changes;
      const running = db
        .prepare(
          `UPDATE jobs SET status = 'interrupted',
             error = COALESCE(error, 'El contenedor se reinició con el job en marcha.'),
             finished_at = ?
           WHERE status = 'running'`,
        )
        .run(now).changes;
      return paused + running;
    },
  };
}