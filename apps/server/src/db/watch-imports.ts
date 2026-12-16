import type { WatchImport } from '@videostudio/shared';
import type { Db } from './client.js';

interface WatchRow {
  id: string;
  path: string;
  mtime_ms: number;
  size_bytes: number;
  video_id: string | null;
  status: WatchImport['status'];
  error: string | null;
  created_at: number;
}

const map = (row: WatchRow): WatchImport => ({
  id: row.id,
  path: row.path,
  mtimeMs: row.mtime_ms,
  sizeBytes: row.size_bytes,
  videoId: row.video_id,
  status: row.status,
  error: row.error,
  createdAt: row.created_at,
});

export interface WatchImportsRepo {
  insert(record: {
    id: string;
    path: string;
    mtimeMs: number;
    sizeBytes: number;
    videoId: string | null;
    status: WatchImport['status'];
    error: string | null;
  }): WatchImport;
  findByVersion(path: string, mtimeMs: number, sizeBytes: number): WatchImport | null;
  listRecent(limit?: number): WatchImport[];
}

export function createWatchImportsRepo(db: Db): WatchImportsRepo {
  const readOne = db.prepare('SELECT * FROM watch_imports WHERE id = ?');
  return {
    insert(record) {
      db.prepare(
        `INSERT INTO watch_imports (id, path, mtime_ms, size_bytes, video_id, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        record.path,
        record.mtimeMs,
        record.sizeBytes,
        record.videoId,
        record.status,
        record.error,
        Date.now(),
      );
      return map(readOne.get(record.id) as WatchRow);
    },
    findByVersion(path, mtimeMs, sizeBytes) {
      const row = db
        .prepare('SELECT * FROM watch_imports WHERE path = ? AND mtime_ms = ? AND size_bytes = ?')
        .get(path, mtimeMs, sizeBytes) as WatchRow | undefined;
      return row ? map(row) : null;
    },
    listRecent(limit = 50) {
      const rows = db
        .prepare('SELECT * FROM watch_imports ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(limit) as WatchRow[];
      return rows.map(map);
    },
  };
}
