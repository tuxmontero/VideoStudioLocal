import type { DerivativeKind, Video, VideoDerivative, VideoStatus } from '@videostudio/shared';
import type { Db } from './client.js';

interface VideoRow {
  id: string;
  original_path: string;
  original_name: string;
  sha256: string;
  size_bytes: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  rotation: number;
  probe_json: string | null;
  status: VideoStatus;
  created_at: number;
}

interface DerivativeRow {
  video_id: string;
  kind: DerivativeKind;
  path: string;
  width: number | null;
  height: number | null;
  size_bytes: number | null;
  created_at: number;
}

export interface VideoInsert {
  id: string;
  originalPath: string;
  originalName: string;
  sha256: string;
  sizeBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  rotation: number;
  probeJson: string | null;
  status: VideoStatus;
}

export interface VideoListOptions {
  page: number;
  pageSize: number;
  sort?: 'created_at' | 'original_name' | 'duration_ms' | 'size_bytes';
  order?: 'asc' | 'desc';
  query?: string;
}

const SORT_COLUMNS = {
  created_at: 'created_at',
  original_name: 'original_name',
  duration_ms: 'duration_ms',
  size_bytes: 'size_bytes',
} as const;

export interface VideosRepo {
  insert(video: VideoInsert): Video;
  byId(id: string): Video | null;
  bySha(sha256: string): Video | null;
  list(options: VideoListOptions): { data: Video[]; total: number };
  /** Ruta relativa a DATA_DIR del original (null si no existe la fila). */
  originalPath(id: string): string | null;
  delete(id: string): boolean;
  upsertDerivative(derivative: Omit<VideoDerivative, 'createdAt'>): VideoDerivative;
  derivatives(videoId: string): VideoDerivative[];
}

export function createVideosRepo(db: Db): VideosRepo {
  const mapDerivative = (row: DerivativeRow): VideoDerivative => ({
    videoId: row.video_id,
    kind: row.kind,
    path: row.path,
    width: row.width,
    height: row.height,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  });

  const derivativesStmt = db.prepare(
    'SELECT * FROM video_derivatives WHERE video_id = ? ORDER BY kind',
  );

  const mapVideo = (row: VideoRow, derivatives: VideoDerivative[]): Video => ({
    id: row.id,
    originalName: row.original_name,
    sha256: row.sha256,
    sizeBytes: row.size_bytes,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    fps: row.fps,
    videoCodec: row.video_codec,
    audioCodec: row.audio_codec,
    rotation: row.rotation,
    status: row.status,
    createdAt: row.created_at,
    derivatives,
  });

  return {
    insert(video) {
      db.prepare(
        `INSERT INTO videos
           (id, original_path, original_name, sha256, size_bytes, duration_ms, width, height,
            fps, video_codec, audio_codec, rotation, probe_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        video.id,
        video.originalPath,
        video.originalName,
        video.sha256,
        video.sizeBytes,
        video.durationMs,
        video.width,
        video.height,
        video.fps,
        video.videoCodec,
        video.audioCodec,
        video.rotation,
        video.probeJson,
        video.status,
        Date.now(),
      );
      const created = this.byId(video.id);
      if (!created) throw new Error('No se pudo leer el vídeo recién creado.');
      return created;
    },

    byId(id) {
      const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as VideoRow | undefined;
      if (!row) return null;
      return mapVideo(row, (derivativesStmt.all(id) as DerivativeRow[]).map(mapDerivative));
    },

    bySha(sha256) {
      const row = db.prepare('SELECT * FROM videos WHERE sha256 = ?').get(sha256) as
        | VideoRow
        | undefined;
      if (!row) return null;
      return mapVideo(row, (derivativesStmt.all(row.id) as DerivativeRow[]).map(mapDerivative));
    },

    list(options) {
      const column = SORT_COLUMNS[options.sort ?? 'created_at'];
      const direction = options.order === 'asc' ? 'ASC' : 'DESC';
      const pageSize = Math.min(Math.max(options.pageSize, 1), 200);
      const page = Math.max(options.page, 1);
      const filter = options.query?.trim();

      const where = filter ? 'WHERE original_name LIKE ?' : '';
      const params = filter ? [`%${filter}%`] : [];

      const total = (
        db.prepare(`SELECT COUNT(*) AS total FROM videos ${where}`).get(...params) as {
          total: number;
        }
      ).total;

      const rows = db
        .prepare(
          `SELECT * FROM videos ${where} ORDER BY ${column} ${direction}, id ASC LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, (page - 1) * pageSize) as VideoRow[];

      return {
        data: rows.map((row) =>
          mapVideo(row, (derivativesStmt.all(row.id) as DerivativeRow[]).map(mapDerivative)),
        ),
        total,
      };
    },

    originalPath(id) {
      const row = db.prepare('SELECT original_path FROM videos WHERE id = ?').get(id) as
        | { original_path: string }
        | undefined;
      return row?.original_path ?? null;
    },

    delete(id) {
      return db.prepare('DELETE FROM videos WHERE id = ?').run(id).changes > 0;
    },

    upsertDerivative(derivative) {
      const createdAt = Date.now();
      db.prepare(
        `INSERT INTO video_derivatives (video_id, kind, path, width, height, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (video_id, kind) DO UPDATE SET
           path = excluded.path,
           width = excluded.width,
           height = excluded.height,
           size_bytes = excluded.size_bytes,
           created_at = excluded.created_at`,
      ).run(
        derivative.videoId,
        derivative.kind,
        derivative.path,
        derivative.width,
        derivative.height,
        derivative.sizeBytes,
        createdAt,
      );
      return { ...derivative, createdAt };
    },

    derivatives(videoId) {
      return (derivativesStmt.all(videoId) as DerivativeRow[]).map(mapDerivative);
    },
  };
}