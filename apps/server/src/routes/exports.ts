import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import {
  CreateExportBodySchema,
  CreateExportResponseSchema,
  CreateSubtitleStyleBodySchema,
  ExportListSchema,
  ExportSchema,
  MUSIC_EXTENSIONS,
  MusicUploadResponseSchema,
  OutputSettingsSchema,
  SubtitleStyleListSchema,
  SubtitleStyleRecordSchema,
  UpdateOutputBodySchema,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import { HttpError } from '../http-error.js';
import type { MediaProbeFn } from '../media/ffprobe.js';
import { resolveSafePath } from '../media/paths.js';
import type { ExportsService } from '../services/exports.js';
import type { JobRunner } from '../services/jobs.js';
import type { OutputService } from '../services/output.js';
import type { ProjectService } from '../services/projects.js';
import type { SubtitleStylesService } from '../services/subtitle-styles.js';

const MUSIC_MAX_BYTES = 50 * 1024 * 1024;

interface ExportRouteDeps {
  config: Config;
  rootDir: string;
  exports: ExportsService;
  outputs: OutputService;
  styles: SubtitleStylesService;
  projects: ProjectService;
  probe: MediaProbeFn;
  jobs: JobRunner;
}

export function registerExportRoutes(app: FastifyInstance, deps: ExportRouteDeps): void {
  const { config, rootDir, exports, outputs, styles, projects, probe, jobs } = deps;

  // --- Ajustes de salida ----------------------------------------------------

  app.get('/api/projects/:id/output', async (request) => {
    const { id } = request.params as { id: string };
    return OutputSettingsSchema.parse(outputs.get(id));
  });

  app.put('/api/projects/:id/output', async (request) => {
    const { id } = request.params as { id: string };
    const body = UpdateOutputBodySchema.parse(request.body);
    return OutputSettingsSchema.parse(outputs.update(id, body));
  });

  // --- Estilos de subtítulos ------------------------------------------------

  app.get('/api/subtitle-styles', async () => {
    const data = styles.list();
    return SubtitleStyleListSchema.parse({ data, total: data.length });
  });

  app.post('/api/subtitle-styles', async (request, reply) => {
    const body = CreateSubtitleStyleBodySchema.parse(request.body);
    return reply.code(201).send(SubtitleStyleRecordSchema.parse(styles.create(body)));
  });

  app.delete('/api/subtitle-styles/:id', async (request) => {
    const { id } = request.params as { id: string };
    styles.remove(id);
    return { deleted: true };
  });

  // --- Música del proyecto --------------------------------------------------

  app.post('/api/projects/:id/audio/music', async (request) => {
    const { id } = request.params as { id: string };
    outputs.get(id); // 404 si el proyecto no existe

    const part = await request.file();
    if (!part) {
      throw new HttpError(
        400,
        `Falta el archivo de música. Envía multipart/form-data con el campo "file" (${MUSIC_EXTENSIONS.join(', ')}).`,
      );
    }
    const originalName = (part.filename ?? '').trim();
    const ext = extname(originalName).toLowerCase();
    if (!originalName || !(MUSIC_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new HttpError(
        400,
        `Formato de música no admitido (${ext || 'sin extensión'}). Se aceptan: ${MUSIC_EXTENSIONS.join(', ')}.`,
      );
    }

    const tempDir = join(config.DATA_DIR, 'temp');
    const musicDir = join(config.DATA_DIR, 'media', 'music', id);
    await mkdir(tempDir, { recursive: true });
    await mkdir(musicDir, { recursive: true });
    const tmpPath = join(tempDir, `music-${randomUUID()}.part`);
    const fileName = `${randomUUID()}${ext}`;

    let bytes = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MUSIC_MAX_BYTES) {
          callback(new HttpError(413, 'La música supera el máximo de 50 MB.'));
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(part.file, limiter, createWriteStream(tmpPath));
      if (part.file.truncated) {
        throw new HttpError(413, 'La música supera el máximo de 50 MB.');
      }
      if (bytes === 0) throw new HttpError(400, 'El archivo está vacío.');

      const probed = await probe(tmpPath);
      if (!probed.audioCodec) {
        throw new HttpError(422, 'El archivo no tiene pista de audio válida.');
      }

      const destination = join(musicDir, fileName);
      await rename(tmpPath, destination);
      const current = outputs.get(id);
      const previous = current.audio.music;
      const settings = outputs.update(id, {
        audio: {
          ...current.audio,
          music: { path: `media/music/${id}/${fileName}`, originalName },
        },
      });
      if (previous && previous.path !== settings.audio.music?.path) {
        if (previous.path.startsWith(`media/music/${id}/`)) {
          const absolute = resolveSafePath(rootDir, previous.path);
          await rm(absolute, { force: true }).catch(() => undefined);
        }
      }
      return MusicUploadResponseSchema.parse({
        settings,
        project: projects.detail(id),
      });
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
  });

  app.delete('/api/projects/:id/audio/music', async (request) => {
    const { id } = request.params as { id: string };
    const current = outputs.get(id);
    const previous = current.audio.music;
    if (previous) {
      if (previous.path.startsWith(`media/music/${id}/`)) {
        const absolute = resolveSafePath(rootDir, previous.path);
        await rm(absolute, { force: true }).catch(() => undefined);
      }
      const settings = outputs.update(id, { audio: { ...current.audio, music: null } });
      return OutputSettingsSchema.parse(settings);
    }
    return OutputSettingsSchema.parse(current);
  });

  // --- Exports --------------------------------------------------------------

  app.post('/api/projects/:id/exports', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = CreateExportBodySchema.parse(request.body ?? {});
    const result = exports.createQueued(id, body.format);
    jobs.notifyNewJob();
    return reply.code(202).send(CreateExportResponseSchema.parse(result));
  });

  app.get('/api/projects/:id/exports', async (request) => {
    const { id } = request.params as { id: string };
    const data = exports.list(id);
    return ExportListSchema.parse({ data, total: data.length });
  });

  app.get('/api/exports/:id', async (request) => {
    const { id } = request.params as { id: string };
    return ExportSchema.parse(exports.get(id));
  });

  app.delete('/api/exports/:id', async (request) => {
    const { id } = request.params as { id: string };
    await exports.remove(id);
    return { deleted: true };
  });
}
