import type { OverlayKind } from '@videostudio/shared';
import type { Db } from './client.js';

interface OverlayRow {
  id: string;
  project_id: string;
  kind: OverlayKind;
  media_id: string | null;
  label: string | null;
  anchor_kind: 'words' | 'time';
  anchor_word_start_idx: number | null;
  anchor_word_end_idx: number | null;
  source_start_ms: number;
  source_end_ms: number;
  config_json: string;
  orphaned: number;
  orphan_reason: string | null;
  created_at: number;
  updated_at: number;
}

export interface OverlayRowRecord {
  id: string;
  projectId: string;
  kind: OverlayKind;
  mediaId: string | null;
  label: string | null;
  anchorKind: 'words' | 'time';
  wordStartIdx: number | null;
  wordEndIdx: number | null;
  sourceStartMs: number;
  sourceEndMs: number;
  configJson: string;
  orphaned: boolean;
  orphanReason: string | null;
  createdAt: number;
  updatedAt: number;
}

const map = (row: OverlayRow): OverlayRowRecord => ({
  id: row.id,
  projectId: row.project_id,
  kind: row.kind,
  mediaId: row.media_id,
  label: row.label,
  anchorKind: row.anchor_kind,
  wordStartIdx: row.anchor_word_start_idx,
  wordEndIdx: row.anchor_word_end_idx,
  sourceStartMs: row.source_start_ms,
  sourceEndMs: row.source_end_ms,
  configJson: row.config_json,
  orphaned: row.orphaned === 1,
  orphanReason: row.orphan_reason,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface OverlayUpdate {
  mediaId?: string | null;
  label?: string | null;
  anchorKind?: 'words' | 'time';
  wordStartIdx?: number | null;
  wordEndIdx?: number | null;
  sourceStartMs?: number;
  sourceEndMs?: number;
  configJson?: string;
  orphaned?: boolean;
  orphanReason?: string | null;
}

export interface OverlaysRepo {
  insert(record: {
    id: string;
    projectId: string;
    kind: OverlayKind;
    mediaId: string | null;
    label: string | null;
    anchorKind: 'words' | 'time';
    wordStartIdx: number | null;
    wordEndIdx: number | null;
    sourceStartMs: number;
    sourceEndMs: number;
    configJson: string;
  }): OverlayRowRecord;
  byId(id: string): OverlayRowRecord | null;
  list(projectId: string): OverlayRowRecord[];
  update(id: string, patch: OverlayUpdate): void;
  delete(id: string): boolean;
  deleteByProject(projectId: string): void;
  countByMedia(mediaId: string): number;
}

export function createOverlaysRepo(db: Db): OverlaysRepo {
  return {
    insert(record) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO edl_overlays
           (id, project_id, kind, media_id, label, anchor_kind, anchor_word_start_idx,
            anchor_word_end_idx, source_start_ms, source_end_ms, config_json, orphaned,
            orphan_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      ).run(
        record.id,
        record.projectId,
        record.kind,
        record.mediaId,
        record.label,
        record.anchorKind,
        record.wordStartIdx,
        record.wordEndIdx,
        record.sourceStartMs,
        record.sourceEndMs,
        record.configJson,
        now,
        now,
      );
      const row = db.prepare('SELECT * FROM edl_overlays WHERE id = ?').get(record.id) as OverlayRow;
      return map(row);
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM edl_overlays WHERE id = ?').get(id) as
        | OverlayRow
        | undefined;
      return row ? map(row) : null;
    },

    list(projectId) {
      const rows = db
        .prepare('SELECT * FROM edl_overlays WHERE project_id = ? ORDER BY source_start_ms ASC, created_at ASC')
        .all(projectId) as OverlayRow[];
      return rows.map(map);
    },

    update(id, patch) {
      const fields: string[] = [];
      const params: Array<string | number | null> = [];
      const columns: Array<[keyof OverlayUpdate, string]> = [
        ['mediaId', 'media_id'],
        ['label', 'label'],
        ['anchorKind', 'anchor_kind'],
        ['wordStartIdx', 'anchor_word_start_idx'],
        ['wordEndIdx', 'anchor_word_end_idx'],
        ['sourceStartMs', 'source_start_ms'],
        ['sourceEndMs', 'source_end_ms'],
        ['configJson', 'config_json'],
        ['orphaned', 'orphaned'],
        ['orphanReason', 'orphan_reason'],
      ];
      for (const [key, column] of columns) {
        if (patch[key] === undefined) continue;
        fields.push(`${column} = ?`);
        if (key === 'orphaned') params.push(patch[key] ? 1 : 0);
        else params.push(patch[key] as string | number | null);
      }
      if (!fields.length) return;
      fields.push('updated_at = ?');
      params.push(Date.now(), id);
      db.prepare(`UPDATE edl_overlays SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    },

    delete(id) {
      return db.prepare('DELETE FROM edl_overlays WHERE id = ?').run(id).changes > 0;
    },

    deleteByProject(projectId) {
      db.prepare('DELETE FROM edl_overlays WHERE project_id = ?').run(projectId);
    },

    countByMedia(mediaId) {
      return (
        db.prepare('SELECT COUNT(*) AS total FROM edl_overlays WHERE media_id = ?').get(mediaId) as {
          total: number;
        }
      ).total;
    },
  };
}
