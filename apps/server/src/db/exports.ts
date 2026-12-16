import type { ExportRecord, ExportStatus } from '@videostudio/shared';
import type { Db } from './client.js';

interface ExportRow {
  id: string;
  project_id: string;
  job_id: string | null;
  status: ExportStatus;
  progress: number;
  stage: string | null;
  encoder: string | null;
  lane: string | null;
  file_path: string | null;
  size_bytes: number | null;
  duration_ms: number | null;
  params_json: string;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

const map = (row: ExportRow): ExportRecord => ({
  id: row.id,
  projectId: row.project_id,
  jobId: row.job_id,
  status: row.status,
  progress: row.progress,
  stage: row.stage,
  encoder: row.encoder,
  lane: row.lane,
  filePath: row.file_path,
  fileUrl: row.file_path ? `/${row.file_path.replace(/^exports\//, 'exports/')}` : null,
  sizeBytes: row.size_bytes,
  durationMs: row.duration_ms,
  error: row.error,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export interface ExportUpdate {
  status?: ExportStatus;
  progress?: number;
  stage?: string | null;
  encoder?: string | null;
  lane?: string | null;
  filePath?: string | null;
  sizeBytes?: number | null;
  durationMs?: number | null;
  error?: string | null;
  startedAt?: number | null;
  finishedAt?: number | null;
}

export interface ExportsRepo {
  insert(input: { id: string; projectId: string; jobId: string; paramsJson: string }): ExportRecord;
  byId(id: string): ExportRecord | null;
  params(id: string): string | null;
  listByProject(projectId: string): ExportRecord[];
  update(id: string, patch: ExportUpdate): void;
  activeForProject(projectId: string): ExportRecord | null;
  saveParams(id: string, paramsJson: string): void;
  markOrphansInterrupted(): number;
  delete(id: string): boolean;
}

export function createExportsRepo(db: Db): ExportsRepo {
  return {
    insert({ id, projectId, jobId, paramsJson }) {
      db.prepare(
        `INSERT INTO exports (id, project_id, job_id, status, progress, params_json, created_at)
         VALUES (?, ?, ?, 'queued', 0, ?, ?)`,
      ).run(id, projectId, jobId, paramsJson, Date.now());
      const row = db.prepare('SELECT * FROM exports WHERE id = ?').get(id) as ExportRow;
      return map(row);
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM exports WHERE id = ?').get(id) as ExportRow | undefined;
      return row ? map(row) : null;
    },

    params(id) {
      const row = db.prepare('SELECT params_json FROM exports WHERE id = ?').get(id) as
        | { params_json: string }
        | undefined;
      return row?.params_json ?? null;
    },

    listByProject(projectId) {
      const rows = db
        .prepare('SELECT * FROM exports WHERE project_id = ? ORDER BY created_at DESC')
        .all(projectId) as ExportRow[];
      return rows.map(map);
    },

    update(id, patch) {
      const fields: string[] = [];
      const values: Array<string | number | null> = [];
      const columns: Array<[keyof ExportUpdate, string]> = [
        ['status', 'status'],
        ['progress', 'progress'],
        ['stage', 'stage'],
        ['encoder', 'encoder'],
        ['lane', 'lane'],
        ['filePath', 'file_path'],
        ['sizeBytes', 'size_bytes'],
        ['durationMs', 'duration_ms'],
        ['error', 'error'],
        ['startedAt', 'started_at'],
        ['finishedAt', 'finished_at'],
      ];
      for (const [key, column] of columns) {
        if (patch[key] === undefined) continue;
        fields.push(`${column} = ?`);
        values.push(patch[key] as string | number | null);
      }
      if (!fields.length) return;
      values.push(id);
      db.prepare(`UPDATE exports SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    },

    activeForProject(projectId) {
      const row = db
        .prepare(
          `SELECT * FROM exports WHERE project_id = ?
             AND status IN ('queued', 'running', 'paused')
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(projectId) as ExportRow | undefined;
      return row ? map(row) : null;
    },

    saveParams(id, paramsJson) {
      db.prepare('UPDATE exports SET params_json = ? WHERE id = ?').run(paramsJson, id);
    },

    markOrphansInterrupted() {
      const result = db
        .prepare(
          `UPDATE exports SET status = 'interrupted',
             error = COALESCE(error, 'El contenedor se reinicio con el export en marcha.'),
             finished_at = ?
           WHERE status IN ('queued', 'running', 'paused')`,
        )
        .run(Date.now());
      return result.changes;
    },

    delete(id) {
      return db.prepare('DELETE FROM exports WHERE id = ?').run(id).changes > 0;
    },
  };
}
