import type { Project, SilencePreset } from '@videostudio/shared';
import type { Db } from './client.js';

interface ProjectRow {
  id: string;
  name: string;
  video_id: string;
  silence_preset: SilencePreset;
  created_at: number;
  updated_at: number;
}

/** Proyecto con lo necesario para pintar la lista sin cargar los cortes. */
export interface ProjectListRow {
  project: Project;
  originalName: string;
  thumbnailPath: string | null;
  sourceDurationMs: number;
}

const mapProject = (row: ProjectRow): Project => ({
  id: row.id,
  name: row.name,
  videoId: row.video_id,
  silencePreset: row.silence_preset,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface ProjectsRepo {
  insert(project: Omit<Project, 'createdAt' | 'updatedAt'>): Project;
  byId(id: string): Project | null;
  byVideo(videoId: string): Project | null;
  list(): ProjectListRow[];
  update(
    id: string,
    patch: { name?: string; silencePreset?: SilencePreset },
  ): Project | null;
  touch(id: string): void;
  delete(id: string): boolean;
}

export function createProjectsRepo(db: Db): ProjectsRepo {
  return {
    insert(project) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO projects (id, name, video_id, silence_preset, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(project.id, project.name, project.videoId, project.silencePreset, now, now);
      const created = this.byId(project.id);
      if (!created) throw new Error('No se pudo leer el proyecto recién creado.');
      return created;
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
        | ProjectRow
        | undefined;
      return row ? mapProject(row) : null;
    },

    byVideo(videoId) {
      const row = db.prepare('SELECT * FROM projects WHERE video_id = ?').get(videoId) as
        | ProjectRow
        | undefined;
      return row ? mapProject(row) : null;
    },

    list() {
      const rows = db
        .prepare(
          `SELECT p.*, v.original_name, v.duration_ms,
                  (SELECT path FROM video_derivatives d
                    WHERE d.video_id = v.id AND d.kind = 'thumbnail') AS thumb
             FROM projects p
             JOIN videos v ON v.id = p.video_id
            ORDER BY p.updated_at DESC`,
        )
        .all() as Array<
        ProjectRow & { original_name: string; duration_ms: number | null; thumb: string | null }
      >;

      return rows.map((row) => ({
        project: mapProject(row),
        originalName: row.original_name,
        thumbnailPath: row.thumb,
        sourceDurationMs: row.duration_ms ?? 0,
      }));
    },

    update(id, patch) {
      const sets: string[] = [];
      const params: Array<string | number> = [];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        params.push(patch.name);
      }
      if (patch.silencePreset !== undefined) {
        sets.push('silence_preset = ?');
        params.push(patch.silencePreset);
      }
      if (!sets.length) return this.byId(id);
      sets.push('updated_at = ?');
      params.push(Date.now(), id);
      db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      return this.byId(id);
    },

    touch(id) {
      db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(Date.now(), id);
    },

    delete(id) {
      return db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes > 0;
    },
  };
}