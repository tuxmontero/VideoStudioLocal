import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, rm, rename, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Logger } from 'pino';
import { MEDIA_EXTENSIONS, type Video } from '@videostudio/shared';
import type { Config } from '../config.js';
import type { VideosRepo, VideoListOptions } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import type { MediaProbeFn } from '../media/ffprobe.js';
import { originalRelativePath, resolveSafePath } from '../media/paths.js';

interface VideoServiceDeps {
  config: Config;
  repo: VideosRepo;
  probe: MediaProbeFn;
  logger: Logger;
}

export interface IngestInput {
  originalName: string;
  stream: NodeJS.ReadableStream & { truncated?: boolean };
}

/**
 * Biblioteca de medios. El original se guarda en solo lectura y no se mueve
 * nunca; todo lo demás son derivados que se pueden regenerar.
 */
export class VideoService {
  constructor(private readonly deps: VideoServiceDeps) {}

  private get root(): string {
    return this.deps.config.DATA_DIR;
  }

  async ingest(input: IngestInput): Promise<Video> {
    const { config, repo, probe, logger } = this.deps;
    const originalName = input.originalName.trim();
    const ext = extname(originalName).toLowerCase();

    if (!originalName || !(MEDIA_EXTENSIONS.video as readonly string[]).includes(ext)) {
      throw new HttpError(
        400,
        `Formato no admitido (${ext || 'sin extensión'}). Se aceptan: ${MEDIA_EXTENSIONS.video.join(', ')}.`,
      );
    }

    const id = randomUUID();
    const tmpPath = join(config.DATA_DIR, 'temp', `${id}.part`);
    await mkdir(join(config.DATA_DIR, 'temp'), { recursive: true });

    const hash = createHash('sha256');
    const hasher = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        callback(null, chunk);
      },
    });

    try {
      await pipeline(input.stream, hasher, createWriteStream(tmpPath));

      if (input.stream.truncated) {
        throw new HttpError(413, `El archivo supera el límite de ${config.MAX_UPLOAD_MB} MB.`);
      }

      const fileStat = await stat(tmpPath);
      if (fileStat.size === 0) throw new HttpError(400, 'El archivo está vacío.');

      const media = await probe(tmpPath);
      if (!media.durationMs || !media.width || !media.height) {
        throw new HttpError(422, 'No se pudo leer el vídeo: falta duración o dimensiones.');
      }

      const sha256 = hash.digest('hex');
      const duplicate = repo.bySha(sha256);
      if (duplicate) {
        throw new HttpError(409, 'Ese vídeo ya está en la biblioteca.', { videoId: duplicate.id });
      }

      const relativePath = originalRelativePath(id, originalName);
      const absolutePath = resolveSafePath(this.root, relativePath);
      await mkdir(join(this.root, 'uploads', id), { recursive: true });
      await rename(tmpPath, absolutePath);
      // El original es inmutable: ni la propia app lo sobrescribe.
      await chmod(absolutePath, 0o444).catch(() => undefined);

      const video = repo.insert({
        id,
        originalPath: relativePath,
        originalName,
        sha256,
        sizeBytes: fileStat.size,
        durationMs: media.durationMs,
        width: media.width,
        height: media.height,
        fps: media.fps,
        videoCodec: media.videoCodec,
        audioCodec: media.audioCodec,
        rotation: media.rotation,
        probeJson: media.raw,
        status: 'ready',
      });

      logger.info({ videoId: video.id, bytes: video.sizeBytes }, 'vídeo subido');
      return video;
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  get(id: string): Video | null {
    return this.deps.repo.byId(id);
  }

  list(options: VideoListOptions): { data: Video[]; total: number } {
    return this.deps.repo.list(options);
  }

  originalPath(id: string): string | null {
    const relative = this.deps.repo.originalPath(id);
    return relative ? resolveSafePath(this.root, relative) : null;
  }

  derivativePath(id: string, relative: string): string {
    return resolveSafePath(this.root, relative);
  }

  /**
   * Borra derivados siempre; el original solo si se pide de forma explícita.
   */
  async remove(id: string, options: { purgeOriginal: boolean }): Promise<{ originalDeleted: boolean }> {
    const video = this.deps.repo.byId(id);
    if (!video) throw new HttpError(404, 'Vídeo no encontrado.');

    for (const derivative of video.derivatives) {
      await rm(resolveSafePath(this.root, derivative.path), { force: true }).catch(() => undefined);
    }
    await rm(join(this.root, 'proxies', id), { recursive: true, force: true }).catch(() => undefined);

    let originalDeleted = false;
    if (options.purgeOriginal) {
      const relative = this.deps.repo.originalPath(id);
      if (relative) {
        await rm(join(this.root, 'uploads', id), { recursive: true, force: true }).catch(
          () => undefined,
        );
        originalDeleted = true;
      }
    }

    this.deps.repo.delete(id);
    this.deps.logger.info({ videoId: id, originalDeleted }, 'vídeo eliminado');
    return { originalDeleted };
  }
}