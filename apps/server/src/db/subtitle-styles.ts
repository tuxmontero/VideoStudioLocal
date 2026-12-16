import type { SubtitleStyle, SubtitleStyleRecord } from '@videostudio/shared';
import type { Db } from './client.js';

interface StyleRow {
  id: string;
  name: string;
  style_json: string;
  created_at: number;
}

export interface SubtitleStylesRepo {
  list(): SubtitleStyleRecord[];
  insert(record: { id: string; name: string; style: SubtitleStyle }): SubtitleStyleRecord;
  delete(id: string): boolean;
}

export function createSubtitleStylesRepo(db: Db): SubtitleStylesRepo {
  const map = (row: StyleRow): SubtitleStyleRecord => ({
    id: row.id,
    name: row.name,
    style: JSON.parse(row.style_json) as SubtitleStyle,
    createdAt: row.created_at,
  });

  return {
    list() {
      const rows = db.prepare('SELECT * FROM subtitle_styles ORDER BY created_at DESC').all() as StyleRow[];
      return rows.map(map);
    },

    insert({ id, name, style }) {
      db.prepare('INSERT INTO subtitle_styles (id, name, style_json, created_at) VALUES (?, ?, ?, ?)').run(
        id,
        name,
        JSON.stringify(style),
        Date.now(),
      );
      const row = db.prepare('SELECT * FROM subtitle_styles WHERE id = ?').get(id) as StyleRow;
      return map(row);
    },

    delete(id) {
      return db.prepare('DELETE FROM subtitle_styles WHERE id = ?').run(id).changes > 0;
    },
  };
}
