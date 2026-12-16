import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Logger } from 'pino';
import {
  MEDIA_EXTENSIONS,
  RECORDING_CHUNK_BYTES_MAX,
  clampMarkersToDuration,
  type FinishRecordingBody,
  type Marker,
  type Video,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { MarkersRepo } from '../db/markers.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import type { MediaProbeFn, MediaProbe } from '../media/ffprobe.js';
import { resolveSafePath } from '../media/paths.js';
import type { FfmpegRunner } from './ffmpeg-runner.js';

interface RecordingSession {
  id: string;
  path: string;
  bytes: number;
  createdAt: number;
}

interface RecordingsDeps {
  config: Config;
  db: Db;
  videos: VideosRepo;
  markers: MarkersRepo;
  probe: MediaProbeFn;
  ffmpeg: FfmpegRunner;
  logger: Logger;
  /** Solo tests: límite por chunk más pequeño. */
  chunkBytesMax?: number;
}

const sha256File = async (file: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
};

/**
 * Sesiones de grabación en streaming: el navegador manda chunks de
 * MediaRecorder que se escriben en append a temp/recordings/<id>.part. Al
 * terminar el fichero se valida y pasa a ser un vídeo original inmutable.
 */
export class RecordingsService {
  private readonly sessions = new Map<string, RecordingSession>();
  private readonly maxBytes: number;
  private readonly chunkBytesMax: number;
  private readonly recordingsDir: string;

  constructor(private readonly deps: RecordingsDeps) {
    this.maxBytes = deps.config.MAX_UPLOAD_MB * 1024 * 1024;
    this.chunkBytesMax = deps.chunkBytesMax ?? RECORDING_CHUNK_BYTES_MAX;
    this.recordingsDir = join(deps.config.DATA_DIR, 'temp', 'recordings');
  }

  async createSession(): Promise<{ id: string; maxBytes: number; chunkBytesMax: number }> {
    const id = randomUUID();
    await mkdir(this.recordingsDir, { recursive: true });
    const path = join(this.recordingsDir, `${id}.part`);
    await writeFile(path, Buffer.alloc(0));
    this.sessions.set(id, { id, path, bytes: 0, createdAt: Date.now() });
    this.deps.logger.info({ sessionId: id }, 'sesión de grabación creada');
    return { id, maxBytes: this.maxBytes, chunkBytesMax: this.chunkBytesMax };
  }

  async appendChunk(
    id: string,
    stream: NodeJS.ReadableStream & { truncated?: boolean },
  ): Promise<{ received: number; totalBytes: number }> {
    const session = this.sessions.get(id);
    if (!session) throw new HttpError(404, 'Sesión de grabación no encontrada o caducada.');
    const chunkPath = `${session.path}.${randomUUID()}.chunk`;

    const chunkLimit = this.chunkBytesMax;
    let chunkBytes = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        chunkBytes += chunk.length;
        if (chunkBytes > chunkLimit) {
          callback(new HttpError(413, 'El chunk supera el tamaño máximo permitido.'));
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(stream, limiter, createWriteStream(chunkPath));
      if (stream.truncated) {
        throw new HttpError(413, 'El chunk supera el tamaño máximo permitido.');
      }
      const chunkStat = await stat(chunkPath);
      if (chunkStat.size === 0) throw new HttpError(400, 'Chunk vacío.');
      if (session.bytes + chunkStat.size > this.maxBytes) {
        throw new HttpError(
          413,
          `La grabación supera el máximo de ${this.deps.config.MAX_UPLOAD_MB} MB.`,
        );
      }
      await pipeline(createReadStream(chunkPath), createWriteStream(session.path, { flags: 'a' }));
      session.bytes += chunkStat.size;
      return { received: chunkStat.size, totalBytes: session.bytes };
    } finally {
      await rm(chunkPath, { force: true }).catch(() => undefined);
    }
  }

  async finish(
    id: string,
    body: FinishRecordingBody,
  ): Promise<{ video: Video; markers: Marker[] }> {
    const { config, db, videos, markers, probe, logger } = this.deps;
    const session = this.sessions.get(id);
    if (!session) throw new HttpError(404, 'Sesión de grabación no encontrada o caducada.');
    this.sessions.delete(id);

    let targetPath: string | null = null;
    try {
      if (session.bytes <= 0) throw new HttpError(400, 'La grabación está vacía.');

      const rawName = (body.originalName ?? '').trim();
      const hasExt = rawName ? extname(rawName) !== '' : false;
      const originalName = rawName
        ? hasExt
          ? rawName
          : `${rawName}.webm`
        : `grabacion-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
      const ext = extname(originalName).toLowerCase();
      if (!(MEDIA_EXTENSIONS.video as readonly string[]).includes(ext)) {
        throw new HttpError(
          400,
          `Formato de grabación no admitido (${ext || 'sin extensión'}). Se aceptan: ${MEDIA_EXTENSIONS.video.join(', ')}.`,
        );
      }

      const { ffmpeg } = this.deps;
      const usable = (value: MediaProbe | null): boolean =>
        Boolean(value && value.durationMs && value.width && value.height && value.videoCodec);
      let media: MediaProbe | null = null;
      try {
        media = await probe(session.path);
      } catch {
        media = null;
      }
      if (!usable(media)) {
        // MediaRecorder escribe WebM en vivo sin duración en la cabecera: un remux
        // con stream copy la fija para que ffprobe y el pipeline lo entiendan.
        const fixedPath = `${session.path}.fixed${ext}`;
        try {
          await ffmpeg.run({ args: ['-i', session.path, '-c', 'copy', '-y', fixedPath] });
          const remuxed = await probe(fixedPath);
          if (usable(remuxed)) {
            await rm(session.path, { force: true });
            await rename(fixedPath, session.path);
            media = remuxed;
          } else {
            await rm(fixedPath, { force: true }).catch(() => undefined);
          }
        } catch {
          await rm(fixedPath, { force: true }).catch(() => undefined);
        }
      }
      if (!media || !media.durationMs || !media.width || !media.height || !media.videoCodec) {
        logger.warn(
          {
            sessionId: id,
            durationMs: media?.durationMs ?? null,
            width: media?.width ?? null,
            height: media?.height ?? null,
            videoCodec: media?.videoCodec ?? null,
          },
          'grabación no válida según ffprobe',
        );
        throw new HttpError(422, 'La grabación no es un vídeo válido (ffprobe no lo reconoce).');
      }
      const durationMs = media.durationMs;
      const width = media.width;
      const height = media.height;
      const videoCodec = media.videoCodec;
      const audioCodec = media.audioCodec;
      // MediaRecorder WebM (live) reporta r_frame_rate 1000 por su timebase de 1 ms;
      // el canvas graba a 30 fps reales, así que se normaliza el metadato.
      const fps = media.fps && media.fps > 0 && media.fps <= 120 ? media.fps : 30;
      const rotation = media.rotation;
      const probeJson = media.raw;

      let normalizedMarkers;
      try {
        normalizedMarkers = clampMarkersToDuration(body.markers, durationMs);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      }

      const sha256 = await sha256File(session.path);
      const duplicate = videos.bySha(sha256);
      if (duplicate) {
        throw new HttpError(409, 'Esa grabación ya está en la biblioteca.', {
          videoId: duplicate.id,
        });
      }

      const videoId = randomUUID();
      const relativePath = `uploads/${videoId}/original${ext}`;
      targetPath = resolveSafePath(config.DATA_DIR, relativePath);
      await mkdir(join(config.DATA_DIR, 'uploads', videoId), { recursive: true });
      await rename(session.path, targetPath);
      await chmod(targetPath, 0o444).catch(() => undefined);
      const fileStat = await stat(targetPath);

      const insertedMarkers: Marker[] = [];
      const run = db.transaction((): Video => {
        const inserted = videos.insert({
          id: videoId,
          originalPath: relativePath,
          originalName,
          sha256,
          sizeBytes: fileStat.size,
          durationMs,
          width,
          height,
          fps,
          videoCodec,
          audioCodec,
          rotation,
          probeJson,
          status: 'ready',
        });
        for (const marker of normalizedMarkers) {
          insertedMarkers.push(
            markers.insert({
              id: randomUUID(),
              videoId,
              kind: marker.kind,
              timeMs: marker.timeMs,
              endMs: marker.endMs,
              note: marker.note,
            }),
          );
        }
        return inserted;
      });
      const video = run();

      logger.info(
        {
          videoId,
          durationMs: video.durationMs,
          bytes: video.sizeBytes,
          markers: insertedMarkers.length,
        },
        'grabación finalizada',
      );
      return { video, markers: insertedMarkers };
    } catch (error) {
      await rm(session.path, { force: true }).catch(() => undefined);
      if (targetPath) await rm(targetPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async cancel(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) throw new HttpError(404, 'Sesión de grabación no encontrada o caducada.');
    this.sessions.delete(id);
    await rm(session.path, { force: true }).catch(() => undefined);
  }
}
