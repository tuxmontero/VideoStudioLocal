import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DeleteVideoBodySchema,
  MEDIA_EXTENSIONS,
  PrepareVideoResponseSchema,
  TranscribeBodySchema,
  TranscribeResponseSchema,
  TranscriptSchema,
  UpdateTranscriptWordsBodySchema,
  VideoSchema,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { JobsRepo } from '../db/jobs.js';
import { HttpError } from '../http-error.js';
import type { JobRunner } from '../services/jobs.js';
import type { TranscriptService } from '../services/transcripts.js';
import type { VideoService } from '../services/videos.js';

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
  sort: z.enum(['created_at', 'original_name', 'duration_ms', 'size_bytes']).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  q: z.string().trim().max(120).optional(),
});

interface VideoDeps {
  config: Config;
  videos: VideoService;
  transcripts: TranscriptService;
  jobsRepo: JobsRepo;
  jobs: JobRunner;
}

export function registerVideoRoutes(app: FastifyInstance, deps: VideoDeps): void {
  const { videos, transcripts, jobsRepo, jobs } = deps;

  app.get('/api/videos', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    const { data, total } = videos.list({
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      order: query.order,
      query: query.q,
    });
    return { data, total, page: query.page, pageSize: query.pageSize };
  });

  app.get('/api/videos/:id', async (request) => {
    const { id } = request.params as { id: string };
    const video = videos.get(id);
    if (!video) throw new HttpError(404, 'Vídeo no encontrado.');
    return VideoSchema.parse(video);
  });

  app.post('/api/videos', async (request, reply) => {
    const part = await request.file();
    if (!part) {
      throw new HttpError(
        400,
        `Falta el archivo. Envía multipart/form-data con el campo "file" (${MEDIA_EXTENSIONS.video.join(', ')}).`,
      );
    }
    const video = await videos.ingest({ originalName: part.filename, stream: part.file });
    return reply.code(201).send(VideoSchema.parse(video));
  });

  app.delete('/api/videos/:id', async (request) => {
    const { id } = request.params as { id: string };
    const body = DeleteVideoBodySchema.parse(request.body ?? {});
    const result = await videos.remove(id, { purgeOriginal: body.purgeOriginal });
    return { deleted: true, originalDeleted: result.originalDeleted };
  });

  app.post('/api/videos/:id/prepare', async (request, reply) => {
    const { id } = request.params as { id: string };
    const video = videos.get(id);
    if (!video) throw new HttpError(404, 'Vídeo no encontrado.');

    const job = jobsRepo.insert({ id: randomUUID(), type: 'prepare_video', videoId: id });
    jobs.notifyNewJob();
    return reply
      .code(202)
      .send(PrepareVideoResponseSchema.parse({ jobId: job.id, status: 'queued' }));
  });

  // --- Transcripción (F3) ---------------------------------------------------

  app.post('/api/videos/:id/transcribe', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = TranscribeBodySchema.parse(request.body ?? {});
    const video = videos.get(id);
    if (!video) throw new HttpError(404, 'Vídeo no encontrado.');

    if (jobsRepo.activeFor('transcribe', id)) {
      throw new HttpError(409, 'Ya hay una transcripción en curso para este vídeo.');
    }

    const job = jobsRepo.insert({
      id: randomUUID(),
      type: 'transcribe',
      videoId: id,
      payloadJson: JSON.stringify({ videoId: id, language: body.language }),
    });
    jobs.notifyNewJob();
    return reply
      .code(202)
      .send(TranscribeResponseSchema.parse({ jobId: job.id, status: 'queued' }));
  });

  app.get('/api/videos/:id/transcript', async (request) => {
    const { id } = request.params as { id: string };
    return TranscriptSchema.parse(transcripts.byVideo(id));
  });

  app.patch('/api/videos/:id/transcript', async (request) => {
    const { id } = request.params as { id: string };
    const body = UpdateTranscriptWordsBodySchema.parse(request.body);
    return TranscriptSchema.parse(transcripts.updateWords(id, body.words));
  });

  app.delete('/api/videos/:id/transcript', async (request) => {
    const { id } = request.params as { id: string };
    return transcripts.remove(id);
  });
}