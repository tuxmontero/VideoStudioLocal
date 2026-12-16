import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Logger } from 'pino';
import {
  ALL_MEDIA_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MEDIA_MAX_BYTES,
  MEDIA_VIDEO_EXTENSIONS,
  type MediaAsset,
  type MediaKind,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { MediaListOptions, MediaRepo } from '../db/media.js';
import type { OverlaysRepo } from '../db/overlays.js';
import { HttpError } from '../http-error.js';
import type { MediaProbeFn } from '../media/ffprobe.js';
import { resolveSafePath } from '../media/paths.js';
import type { FfmpegRunner } from './ffmpeg-runner.js';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
};

interface MediaServiceDeps {
  config: Config;
  repo: MediaRepo;
  overlays: OverlaysRepo;
  ffmpeg: FfmpegRunner;
  probe: MediaProbeFn;
  logger: Logger;
  /** Proyectos que usan el medio como marca de agua (F7). */
  watermarkUsers?: (mediaId: string) => number;
}

export interface MediaIngestInput {
  originalName: string;
  stream: NodeJS.ReadableStream & { truncated?: boolean };
}

/** Biblioteca de medios (imágenes y clips) reutilizable por los overlays. */
export class MediaService {
  constructor(private readonly deps: MediaServiceDeps) {}

  list(options: MediaListOptions): { data: MediaAsset[]; total: number } {
    return this.deps.repo.list(options);
  }

  get(id: string): MediaAsset {
    const asset = this.deps.repo.byId(id);
    if (!asset) throw new HttpError(404, 'Medio no encontrado.');
    return asset;
  }

  async ingest(input: MediaIngestInput): Promise<MediaAsset> {
    const { config, repo, probe, ffmpeg, logger } = this.deps;
    const originalName = input.originalName.trim();
    const ext = extname(originalName).toLowerCase();
    if (!originalName || !(ALL_MEDIA_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new HttpError(
        400,
        `Formato no admitido (${ext || 'sin extensión'}). Se aceptan: ${ALL_MEDIA_EXTENSIONS.join(', ')}.`,
      );
    }
    const kind: MediaKind = (IMAGE_EXTENSIONS as readonly string[]).includes(ext)
      ? 'image'
      : 'video';
    if (kind === 'video' && !(MEDIA_VIDEO_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new HttpError(400, 'Extensión de vídeo no admitida.');
    }

    const id = randomUUID();
    const tempDir = join(config.DATA_DIR, 'temp');
    await mkdir(tempDir, { recursive: true });
    const tmpPath = join(tempDir, `media-${id}.part`);
    const thumbTmp = join(tempDir, `media-${id}-thumb.jpg`);

    const hash = createHash('sha256');
    let bytes = 0;
    const transform = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MEDIA_MAX_BYTES) {
          callback(
            new HttpError(413, `El medio supera el máximo de ${MEDIA_MAX_BYTES / (1024 * 1024)} MB.`),
          );
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });

    const cleanup = async (): Promise<void> => {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      await rm(thumbTmp, { force: true }).catch(() => undefined);
    };

    try {
      await pipeline(input.stream, transform, createWriteStream(tmpPath));
      if (input.stream.truncated) {
        throw new HttpError(413, 'El medio supera el tamaño máximo permitido.');
      }
      if (bytes === 0) throw new HttpError(400, 'El archivo está vacío.');

      const media = await probe(tmpPath);
      if (!media.width || !media.height) {
        throw new HttpError(422, 'No se pudo leer el medio: faltan dimensiones.');
      }
      if (kind === 'video' && (!media.durationMs || !media.videoCodec)) {
        throw new HttpError(422, 'El archivo no es un vídeo válido o no tiene duración.');
      }

      const sha256 = hash.digest('hex');
      const duplicate = repo.bySha(sha256);
      if (duplicate) {
        throw new HttpError(409, 'Ese medio ya está en la biblioteca.', { mediaId: duplicate.id });
      }

      // Miniatura: para imagen escala la propia imagen; para vídeo un fotograma.
      const thumbArgs =
        kind === 'image'
          ? ['-i', tmpPath, '-vf', 'scale=480:-2', '-frames:v', '1', '-q:v', '3', '-y', thumbTmp]
          : [
              '-ss',
              '0',
              '-i',
              tmpPath,
              '-frames:v',
              '1',
              '-vf',
              'scale=480:-2',
              '-q:v',
              '3',
              '-y',
              thumbTmp,
            ];
      try {
        await ffmpeg.run({ args: thumbArgs });
      } catch (error) {
        throw new HttpError(
          422,
          `No se pudo generar la miniatura del medio: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      try {
        await stat(thumbTmp);
      } catch {
        throw new HttpError(422, 'No se pudo generar la miniatura del medio.');
      }

      const dirRelative = `media/library/${id}`;
      const assetRelative = `${dirRelative}/asset${ext}`;
      const thumbRelative = `${dirRelative}/thumb.jpg`;
      const dirAbsolute = resolveSafePath(config.DATA_DIR, dirRelative);
      await mkdir(dirAbsolute, { recursive: true });
      await rename(tmpPath, resolveSafePath(config.DATA_DIR, assetRelative));
      await rename(thumbTmp, resolveSafePath(config.DATA_DIR, thumbRelative));

      const asset = repo.insert({
        id,
        kind,
        originalName,
        path: assetRelative,
        thumbPath: thumbRelative,
        mime: MIME_BY_EXT[ext] ?? 'application/octet-stream',
        width: media.width,
        height: media.height,
        durationMs: kind === 'video' ? media.durationMs : null,
        sizeBytes: bytes,
        sha256,
      });
      logger.info({ mediaId: asset.id, kind, bytes }, 'medio añadido a la biblioteca');
      return asset;
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    const { config, repo, overlays, logger } = this.deps;
    const asset = this.get(id);
    const uses = overlays.countByMedia(id);
    if (uses > 0) {
      throw new HttpError(
        409,
        `El medio está usado en ${uses} overlay${uses === 1 ? '' : 's'}; quítalos antes de borrarlo.`,
      );
    }
    const watermarkUses = this.deps.watermarkUsers?.(id) ?? 0;
    if (watermarkUses > 0) {
      throw new HttpError(
        409,
        `El medio es la marca de agua de ${watermarkUses} proyecto${watermarkUses === 1 ? '' : 's'}; quítala antes de borrarlo.`,
      );
    }
    const dirRelative = `media/library/${id}`;
    const dirAbsolute = resolveSafePath(config.DATA_DIR, dirRelative);
    // Solo se borra lo que cuelga exactamente de media/library/<id>.
    if (!asset.path.startsWith(`${dirRelative}/`)) {
      throw new Error('Ruta de medio inesperada.');
    }
    await rm(dirAbsolute, { recursive: true, force: true });
    repo.delete(id);
    logger.info({ mediaId: id }, 'medio borrado de la biblioteca');
  }
}
