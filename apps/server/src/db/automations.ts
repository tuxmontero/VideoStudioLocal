import type { AutoEditConfig } from '@videostudio/shared';
import type { Db } from './client.js';

export interface AutomationsRepo {
  get(projectId: string): AutoEditConfig | null;
  save(projectId: string, config: AutoEditConfig): void;
  delete(projectId: string): void;
}

export function createAutomationsRepo(db: Db): AutomationsRepo {
  return {
    get(projectId) {
      const row = db
        .prepare('SELECT config_json FROM project_automations WHERE project_id = ?')
        .get(projectId) as { config_json: string } | undefined;
      if (!row) return null;
      return JSON.parse(row.config_json) as AutoEditConfig;
    },
    save(projectId, config) {
      db.prepare(
        `INSERT INTO project_automations (project_id, config_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`,
      ).run(projectId, JSON.stringify(config), Date.now());
    },
    delete(projectId) {
      db.prepare('DELETE FROM project_automations WHERE project_id = ?').run(projectId);
    },
  };
}
