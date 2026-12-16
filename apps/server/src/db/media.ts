import type { MediaAsset, MediaKind } from '@videostudio/shared';
import type { Db } from './client.js';

interface MediaRow {
  id: string;
  kind: MediaKind;
  original_name: string;
  path: string;
  thumb_path: string;
  mime: string;
  width: number;
  height: number;
  duration_ms: number | null;
  size_bytes: number;
  sha256: string;
  created_at: number;
}

const map = (row: MediaRow): MediaAsset => ({
  id: row.id,
  kind: row.kind,
  originalName: row.original_name,
  path: row.path,
  thumbPath: row.thumb_path,
  mime: row.mime,
  width: row.width,
  height: row.height,
  durationMs: row.duration_ms,
  sizeBytes: row.size_bytes,
  sha256: row.sha256,
  createdAt: row.created_at,
});

export interface MediaListOptions {
  page: number;
  pageSize: number;
  kind?: MediaKind;
  q?: string;
}

export interface MediaRepo {
  insert(asset: Omit<MediaAsset, 'createdAt'>): MediaAsset;
  byId(id: string): MediaAsset | null;
  bySha(sha256: string): MediaAsset | null;
  list(options: MediaListOptions): { data: MediaAsset[]; total: number };
  delete(id: string): boolean;
}

export function createMediaRepo(db: Db): MediaRepo {
  return {
    insert(asset) {
      db.prepare(
        `INSERT INTO media_assets
           (id, kind, original_name, path, thumb_path, mime, width, height, duration_ms,
            size_bytes, sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        asset.id,
        asset.kind,
        asset.originalName,
        asset.path,
        asset.thumbPath,
        asset.mime,
        asset.width,
        asset.height,
        asset.durationMs,
        asset.sizeBytes,
        asset.sha256,
        Date.now(),
      );
      const row = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(asset.id) as MediaRow;
      return map(row);
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id) as
        | MediaRow
        | undefined;
      return row ? map(row) : null;
    },

    bySha(sha256) {
      const row = db.prepare('SELECT * FROM media_assets WHERE sha256 = ?').get(sha256) as
        | MediaRow
        | undefined;
      return row ? map(row) : null;
    },

    list(options) {
      const page = Math.max(1, options.page);
      const pageSize = Math.min(Math.max(1, options.pageSize), 200);
      const clauses: string[] = [];
      const params: Array<string | number> = [];
      if (options.kind) {
        clauses.push('kind = ?');
        params.push(options.kind);
      }
      if (options.q) {
        clauses.push('original_name LIKE ?');
        params.push(`%${options.q}%`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const total = (
        db.prepare(`SELECT COUNT(*) AS total FROM media_assets ${where}`).get(...params) as {
          total: number;
        }
      ).total;
      const rows = db
        .prepare(`SELECT * FROM media_assets ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...params, pageSize, (page - 1) * pageSize) as MediaRow[];
      return { data: rows.map(map), total };
    },

    delete(id) {
      return db.prepare('DELETE FROM media_assets WHERE id = ?').run(id).changes > 0;
    },
  };
}
