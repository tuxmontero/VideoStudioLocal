import type { CutReason, EdlCutRecord } from '@videostudio/shared';
import type { Db } from './client.js';

interface CutRow {
  id: string;
  project_id: string;
  source_in_ms: number;
  source_out_ms: number;
  enabled: number;
  reason: CutReason;
  payload_json: string | null;
  created_at: number;
  updated_at: number;
}

function safeParse(json: string | null): unknown {
  if (!json) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

const mapCut = (row: CutRow): EdlCutRecord => ({
  id: row.id,
  projectId: row.project_id,
  sourceInMs: row.source_in_ms,
  sourceOutMs: row.source_out_ms,
  enabled: row.enabled === 1,
  reason: row.reason,
  payload: safeParse(row.payload_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface CutInsert {
  id: string;
  projectId: string;
  sourceInMs: number;
  sourceOutMs: number;
  enabled?: boolean;
  reason: CutReason;
  payload?: unknown;
}

export interface CutsRepo {
  list(projectId: string): EdlCutRecord[];
  byProjects(projectIds: string[]): EdlCutRecord[];
  byId(id: string): EdlCutRecord | null;
  insert(cut: CutInsert): EdlCutRecord;
  insertMany(cuts: CutInsert[]): EdlCutRecord[];
  update(
    id: string,
    patch: { sourceInMs?: number; sourceOutMs?: number; enabled?: boolean },
  ): EdlCutRecord | null;
  setEnabledMany(projectId: string, ids: string[], enabled: boolean): number;
  delete(id: string): boolean;
  deleteByProject(projectId: string): number;
}

export function createCutsRepo(db: Db): CutsRepo {
  const insertStmt = db.prepare(
    `INSERT INTO edl_cuts
       (id, project_id, source_in_ms, source_out_ms, enabled, reason, payload_json,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const readOne = db.prepare('SELECT * FROM edl_cuts WHERE id = ?');

  // Sin `this`: el helper se reutiliza desde insertMany y desde el servicio.
  const insertOne = (cut: CutInsert): EdlCutRecord => {
    const now = Date.now();
    insertStmt.run(
      cut.id,
      cut.projectId,
      cut.sourceInMs,
      cut.sourceOutMs,
      cut.enabled === false ? 0 : 1,
      cut.reason,
      cut.payload === undefined || cut.payload === null ? null : JSON.stringify(cut.payload),
      now,
      now,
    );
    const row = readOne.get(cut.id) as CutRow | undefined;
    if (!row) throw new Error('No se pudo leer el corte recién creado.');
    return mapCut(row);
  };

  return {
    list(projectId) {
      const rows = db
        .prepare('SELECT * FROM edl_cuts WHERE project_id = ? ORDER BY source_in_ms')
        .all(projectId) as CutRow[];
      return rows.map(mapCut);
    },

    byProjects(projectIds) {
      if (!projectIds.length) return [];
      const placeholders = projectIds.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT * FROM edl_cuts WHERE project_id IN (${placeholders}) ORDER BY source_in_ms`,
        )
        .all(...projectIds) as CutRow[];
      return rows.map(mapCut);
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM edl_cuts WHERE id = ?').get(id) as CutRow | undefined;
      return row ? mapCut(row) : null;
    },

    insert(cut) {
      return insertOne(cut);
    },

    insertMany(cuts) {
      const insertAll = db.transaction((items: CutInsert[]) => items.map(insertOne));
      return insertAll(cuts);
    },

    update(id, patch) {
      const sets: string[] = [];
      const params: Array<string | number> = [];
      if (patch.sourceInMs !== undefined) {
        sets.push('source_in_ms = ?');
        params.push(patch.sourceInMs);
      }
      if (patch.sourceOutMs !== undefined) {
        sets.push('source_out_ms = ?');
        params.push(patch.sourceOutMs);
      }
      if (patch.enabled !== undefined) {
        sets.push('enabled = ?');
        params.push(patch.enabled ? 1 : 0);
      }
      if (!sets.length) return this.byId(id);
      sets.push('updated_at = ?');
      params.push(Date.now(), id);
      db.prepare(`UPDATE edl_cuts SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      return this.byId(id);
    },

    setEnabledMany(projectId, ids, enabled) {
      if (!ids.length) return 0;
      const placeholders = ids.map(() => '?').join(', ');
      return db
        .prepare(
          `UPDATE edl_cuts SET enabled = ?, updated_at = ?
            WHERE project_id = ? AND id IN (${placeholders})`,
        )
        .run(enabled ? 1 : 0, Date.now(), projectId, ...ids).changes;
    },

    delete(id) {
      return db.prepare('DELETE FROM edl_cuts WHERE id = ?').run(id).changes > 0;
    },

    deleteByProject(projectId) {
      return db.prepare('DELETE FROM edl_cuts WHERE project_id = ?').run(projectId).changes;
    },
  };
}