import type { SuggestionStatus, SuggestionType } from '@videostudio/shared';
import type { Db } from './client.js';

interface SuggestionRow {
  id: string;
  project_id: string;
  provider_id: string | null;
  provider_name: string | null;
  provider_type: string | null;
  model: string | null;
  type: SuggestionType;
  status: SuggestionStatus;
  payload_json: string;
  meta_json: string | null;
  instructions: string | null;
  created_at: number;
  applied_at: number | null;
}

export interface SuggestionRecord {
  id: string;
  projectId: string;
  providerId: string | null;
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  type: SuggestionType;
  status: SuggestionStatus;
  payloadJson: string;
  metaJson: string | null;
  instructions: string | null;
  createdAt: number;
  appliedAt: number | null;
}

const map = (row: SuggestionRow): SuggestionRecord => ({
  id: row.id,
  projectId: row.project_id,
  providerId: row.provider_id,
  providerName: row.provider_name,
  providerType: row.provider_type,
  model: row.model,
  type: row.type,
  status: row.status,
  payloadJson: row.payload_json,
  metaJson: row.meta_json,
  instructions: row.instructions,
  createdAt: row.created_at,
  appliedAt: row.applied_at,
});

export interface SuggestionsRepo {
  insert(record: {
    id: string;
    projectId: string;
    providerId: string | null;
    providerName: string | null;
    providerType: string | null;
    model: string | null;
    type: SuggestionType;
    status: SuggestionStatus;
    payloadJson: string;
    metaJson: string | null;
    instructions: string | null;
  }): SuggestionRecord;
  byId(id: string): SuggestionRecord | null;
  listByProject(projectId: string): SuggestionRecord[];
  updateStatus(id: string, status: SuggestionStatus, appliedAt: number | null): void;
  delete(id: string): boolean;
}

export function createSuggestionsRepo(db: Db): SuggestionsRepo {
  const readOne = db.prepare('SELECT * FROM ai_suggestions WHERE id = ?');
  return {
    insert(record) {
      db.prepare(
        `INSERT INTO ai_suggestions
           (id, project_id, provider_id, provider_name, provider_type, model, type, status,
            payload_json, meta_json, instructions, created_at, applied_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(
        record.id,
        record.projectId,
        record.providerId,
        record.providerName,
        record.providerType,
        record.model,
        record.type,
        record.status,
        record.payloadJson,
        record.metaJson,
        record.instructions,
        Date.now(),
      );
      const row = readOne.get(record.id) as SuggestionRow;
      return map(row);
    },

    byId(id) {
      const row = readOne.get(id) as SuggestionRow | undefined;
      return row ? map(row) : null;
    },

    listByProject(projectId) {
      const rows = db
        .prepare('SELECT * FROM ai_suggestions WHERE project_id = ? ORDER BY created_at DESC, rowid DESC')
        .all(projectId) as SuggestionRow[];
      return rows.map(map);
    },

    updateStatus(id, status, appliedAt) {
      db.prepare('UPDATE ai_suggestions SET status = ?, applied_at = ? WHERE id = ?').run(
        status,
        appliedAt,
        id,
      );
    },

    delete(id) {
      return db.prepare('DELETE FROM ai_suggestions WHERE id = ?').run(id).changes > 0;
    },
  };
}
