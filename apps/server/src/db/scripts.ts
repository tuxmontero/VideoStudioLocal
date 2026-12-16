import type { Script } from '@videostudio/shared';
import type { Db } from './client.js';

interface ScriptRow {
  id: string;
  title: string;
  body: string;
  created_at: number;
  updated_at: number;
}

const map = (row: ScriptRow): Script => ({
  id: row.id,
  title: row.title,
  body: row.body,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface ScriptsRepo {
  list(): Script[];
  insert(script: { id: string; title: string; body: string }): Script;
  byId(id: string): Script | null;
  update(id: string, patch: { title?: string; body?: string }): Script | null;
  delete(id: string): boolean;
}

export function createScriptsRepo(db: Db): ScriptsRepo {
  const readOne = db.prepare('SELECT * FROM teleprompter_scripts WHERE id = ?');
  return {
    list() {
      const rows = db
        .prepare('SELECT * FROM teleprompter_scripts ORDER BY updated_at DESC, created_at DESC')
        .all() as ScriptRow[];
      return rows.map(map);
    },

    insert({ id, title, body }) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO teleprompter_scripts (id, title, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, title, body, now, now);
      const row = readOne.get(id) as ScriptRow;
      return map(row);
    },

    byId(id) {
      const row = readOne.get(id) as ScriptRow | undefined;
      return row ? map(row) : null;
    },

    update(id, patch) {
      const sets: string[] = [];
      const params: Array<string | number> = [];
      if (patch.title !== undefined) {
        sets.push('title = ?');
        params.push(patch.title);
      }
      if (patch.body !== undefined) {
        sets.push('body = ?');
        params.push(patch.body);
      }
      if (!sets.length) return this.byId(id);
      sets.push('updated_at = ?');
      params.push(Date.now(), id);
      db.prepare(`UPDATE teleprompter_scripts SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      return this.byId(id);
    },

    delete(id) {
      return db.prepare('DELETE FROM teleprompter_scripts WHERE id = ?').run(id).changes > 0;
    },
  };
}
