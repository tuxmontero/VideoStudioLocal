import type { Db } from './client.js';

export interface SettingsRepo {
  getJson(key: string): unknown | null;
  setJson(key: string, value: unknown): void;
}

export function createSettingsRepo(db: Db): SettingsRepo {
  return {
    getJson(key) {
      const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as
        | { value_json: string }
        | undefined;
      if (!row) return null;
      try {
        return JSON.parse(row.value_json) as unknown;
      } catch {
        return null;
      }
    },
    setJson(key, value) {
      db.prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(key, JSON.stringify(value), Date.now());
    },
  };
}
