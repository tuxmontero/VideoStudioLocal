import type { ProjectVersion } from '@videostudio/shared';
import type { Db } from './client.js';

interface VersionRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  snapshot_json: string;
  label: string | null;
  created_at: number;
}

const countSnapshot = (snapshotJson: string): { cuts: number; overlays: number } => {
  try {
    const parsed = JSON.parse(snapshotJson) as unknown;
    // F2-F4: el snapshot era directamente el array de cortes.
    if (Array.isArray(parsed)) return { cuts: parsed.length, overlays: 0 };
    if (parsed && typeof parsed === 'object') {
      const snapshot = parsed as { cuts?: unknown; overlays?: unknown };
      return {
        cuts: Array.isArray(snapshot.cuts) ? snapshot.cuts.length : 0,
        overlays: Array.isArray(snapshot.overlays) ? snapshot.overlays.length : 0,
      };
    }
    return { cuts: 0, overlays: 0 };
  } catch {
    return { cuts: 0, overlays: 0 };
  }
};

const mapVersion = (row: VersionRow): ProjectVersion => {
  const counts = countSnapshot(row.snapshot_json);
  return {
    id: row.id,
    projectId: row.project_id,
    parentId: row.parent_id,
    label: row.label,
    cutCount: counts.cuts,
    overlayCount: counts.overlays,
    createdAt: row.created_at,
  };
};

export interface VersionsRepo {
  insert(version: {
    id: string;
    projectId: string;
    parentId: string | null;
    snapshotJson: string;
    label: string | null;
  }): ProjectVersion;
  list(projectId: string, limit?: number): ProjectVersion[];
  byId(id: string): ProjectVersion | null;
  /** Snapshot crudo de una versión (para restaurar). */
  snapshot(id: string): string | null;
  latest(projectId: string): ProjectVersion | null;
  /** Conserva solo las `keep` más recientes; el historial no crece sin límite. */
  prune(projectId: string, keep?: number): number;
}

export function createVersionsRepo(db: Db): VersionsRepo {
  const readOne = db.prepare('SELECT * FROM edl_versions WHERE id = ?');

  return {
    insert(version) {
      db.prepare(
        `INSERT INTO edl_versions (id, project_id, parent_id, snapshot_json, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        version.id,
        version.projectId,
        version.parentId,
        version.snapshotJson,
        version.label,
        Date.now(),
      );
      const row = readOne.get(version.id) as VersionRow | undefined;
      if (!row) throw new Error('No se pudo leer la versión recién creada.');
      return mapVersion(row);
    },

    list(projectId, limit = 50) {
      const rows = db
        .prepare(
          'SELECT * FROM edl_versions WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
        )
        .all(projectId, limit) as VersionRow[];
      return rows.map(mapVersion);
    },

    byId(id) {
      const row = readOne.get(id) as VersionRow | undefined;
      return row ? mapVersion(row) : null;
    },

    snapshot(id) {
      const row = readOne.get(id) as VersionRow | undefined;
      return row?.snapshot_json ?? null;
    },

    latest(projectId) {
      const row = db
        .prepare(
          'SELECT * FROM edl_versions WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .get(projectId) as VersionRow | undefined;
      return row ? mapVersion(row) : null;
    },

    prune(projectId, keep = 100) {
      return db
        .prepare(
          `DELETE FROM edl_versions
            WHERE project_id = ?
              AND id NOT IN (
                SELECT id FROM edl_versions WHERE project_id = ?
                 ORDER BY created_at DESC, rowid DESC LIMIT ?
              )`,
        )
        .run(projectId, projectId, keep).changes;
    },
  };
}