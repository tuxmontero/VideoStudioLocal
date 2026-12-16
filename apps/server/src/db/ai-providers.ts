import type { AIProviderType } from '@videostudio/shared';
import type { Db } from './client.js';

interface ProviderRow {
  id: string;
  name: string;
  type: AIProviderType;
  base_url: string;
  api_key_enc: string | null;
  api_key_mask: string | null;
  default_model: string | null;
  context_tokens: number;
  timeout_ms: number;
  enabled: number;
  allow_internet_transcripts: number;
  created_at: number;
  updated_at: number;
}

export interface AIProviderRecord {
  id: string;
  name: string;
  type: AIProviderType;
  baseUrl: string;
  apiKeyEnc: string | null;
  keyMasked: string | null;
  defaultModel: string | null;
  contextTokens: number;
  timeoutMs: number;
  enabled: boolean;
  allowInternetTranscripts: boolean;
  createdAt: number;
  updatedAt: number;
}

const map = (row: ProviderRow): AIProviderRecord => ({
  id: row.id,
  name: row.name,
  type: row.type,
  baseUrl: row.base_url,
  apiKeyEnc: row.api_key_enc,
  keyMasked: row.api_key_mask,
  defaultModel: row.default_model,
  contextTokens: row.context_tokens,
  timeoutMs: row.timeout_ms,
  enabled: row.enabled === 1,
  allowInternetTranscripts: row.allow_internet_transcripts === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface ProviderUpdate {
  name?: string;
  baseUrl?: string;
  apiKeyEnc?: string | null;
  keyMasked?: string | null;
  defaultModel?: string | null;
  contextTokens?: number;
  timeoutMs?: number;
  enabled?: boolean;
  allowInternetTranscripts?: boolean;
}

export interface AIProvidersRepo {
  list(): AIProviderRecord[];
  byId(id: string): AIProviderRecord | null;
  insert(record: Omit<AIProviderRecord, 'createdAt' | 'updatedAt'>): AIProviderRecord;
  update(id: string, patch: ProviderUpdate): AIProviderRecord | null;
  delete(id: string): boolean;
}

export function createAIProvidersRepo(db: Db): AIProvidersRepo {
  const readOne = db.prepare('SELECT * FROM ai_providers WHERE id = ?');
  return {
    list() {
      const rows = db.prepare('SELECT * FROM ai_providers ORDER BY created_at ASC').all() as ProviderRow[];
      return rows.map(map);
    },

    byId(id) {
      const row = readOne.get(id) as ProviderRow | undefined;
      return row ? map(row) : null;
    },

    insert(record) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO ai_providers
           (id, name, type, base_url, api_key_enc, api_key_mask, default_model,
            context_tokens, timeout_ms, enabled, allow_internet_transcripts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        record.name,
        record.type,
        record.baseUrl,
        record.apiKeyEnc,
        record.keyMasked,
        record.defaultModel,
        record.contextTokens,
        record.timeoutMs,
        record.enabled ? 1 : 0,
        record.allowInternetTranscripts ? 1 : 0,
        now,
        now,
      );
      const row = readOne.get(record.id) as ProviderRow;
      return map(row);
    },

    update(id, patch) {
      const fields: string[] = [];
      const params: Array<string | number | null> = [];
      const columns: Array<[keyof ProviderUpdate, string]> = [
        ['name', 'name'],
        ['baseUrl', 'base_url'],
        ['apiKeyEnc', 'api_key_enc'],
        ['keyMasked', 'api_key_mask'],
        ['defaultModel', 'default_model'],
        ['contextTokens', 'context_tokens'],
        ['timeoutMs', 'timeout_ms'],
        ['enabled', 'enabled'],
        ['allowInternetTranscripts', 'allow_internet_transcripts'],
      ];
      for (const [key, column] of columns) {
        if (patch[key] === undefined) continue;
        fields.push(`${column} = ?`);
        if (key === 'enabled' || key === 'allowInternetTranscripts') {
          params.push(patch[key] ? 1 : 0);
        } else {
          params.push(patch[key] as string | number | null);
        }
      }
      if (!fields.length) return this.byId(id);
      fields.push('updated_at = ?');
      params.push(Date.now(), id);
      db.prepare(`UPDATE ai_providers SET ${fields.join(', ')} WHERE id = ?`).run(...params);
      return this.byId(id);
    },

    delete(id) {
      return db.prepare('DELETE FROM ai_providers WHERE id = ?').run(id).changes > 0;
    },
  };
}
