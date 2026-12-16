import type { Marker, MarkerKind } from '@videostudio/shared';
import type { Db } from './client.js';

interface MarkerRow {
  id: string;
  video_id: string;
  kind: MarkerKind;
  time_ms: number;
  end_ms: number | null;
  note: string | null;
  created_at: number;
}

const map = (row: MarkerRow): Marker => ({
  id: row.id,
  videoId: row.video_id,
  kind: row.kind,
  timeMs: row.time_ms,
  endMs: row.end_ms,
  note: row.note,
  createdAt: row.created_at,
});

export interface MarkerUpdate {
  kind?: MarkerKind;
  timeMs?: number;
  endMs?: number | null;
  note?: string | null;
}

export interface MarkersRepo {
  insert(marker: {
    id: string;
    videoId: string;
    kind: MarkerKind;
    timeMs: number;
    endMs: number | null;
    note: string | null;
  }): Marker;
  byId(id: string): Marker | null;
  listByVideo(videoId: string): Marker[];
  update(id: string, patch: MarkerUpdate): void;
  delete(id: string): boolean;
}

export function createMarkersRepo(db: Db): MarkersRepo {
  const readOne = db.prepare('SELECT * FROM markers WHERE id = ?');
  return {
    insert(marker) {
      db.prepare(
        `INSERT INTO markers (id, video_id, kind, time_ms, end_ms, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        marker.id,
        marker.videoId,
        marker.kind,
        marker.timeMs,
        marker.endMs,
        marker.note,
        Date.now(),
      );
      const row = readOne.get(marker.id) as MarkerRow | undefined;
      if (!row) throw new Error('No se pudo leer el marcador recién creado.');
      return map(row);
    },

    byId(id) {
      const row = readOne.get(id) as MarkerRow | undefined;
      return row ? map(row) : null;
    },

    listByVideo(videoId) {
      const rows = db
        .prepare('SELECT * FROM markers WHERE video_id = ? ORDER BY time_ms ASC, created_at ASC')
        .all(videoId) as MarkerRow[];
      return rows.map(map);
    },

    update(id, patch) {
      const fields: string[] = [];
      const params: Array<string | number | null> = [];
      const columns: Array<[keyof MarkerUpdate, string]> = [
        ['kind', 'kind'],
        ['timeMs', 'time_ms'],
        ['endMs', 'end_ms'],
        ['note', 'note'],
      ];
      for (const [key, column] of columns) {
        if (patch[key] === undefined) continue;
        fields.push(`${column} = ?`);
        params.push(patch[key] as string | number | null);
      }
      if (!fields.length) return;
      params.push(id);
      db.prepare(`UPDATE markers SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    },

    delete(id) {
      return db.prepare('DELETE FROM markers WHERE id = ?').run(id).changes > 0;
    },
  };
}
