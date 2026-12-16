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
  markRunning(id: string, lane: string | null): void;
  updateProgress(id: string, progress: number, stage: string | null): void;
  finish(id: string, status: Exclude<JobStatus, 'queued' | 'running'>, error?: string | null): void;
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

    markOrphansInterrupted() {
      return db
        .prepare(
          `UPDATE jobs SET status = 'interrupted',
             error = COALESCE(error, 'El contenedor se reinició con el job en marcha.'),
             finished_at = ?
           WHERE status = 'running'`,
        )
        .run(Date.now()).changes;
    },
  };
}