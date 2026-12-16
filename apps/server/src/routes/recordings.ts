import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  CreateRecordingResponseSchema,
  FinishRecordingBodySchema,
  FinishRecordingResponseSchema,
} from '@videostudio/shared';
import type { JobsRepo } from '../db/jobs.js';
import { HttpError } from '../http-error.js';
import type { JobRunner } from '../services/jobs.js';
import type { ProjectService } from '../services/projects.js';
import type { RecordingsService } from '../services/recordings.js';

interface RecordingRouteDeps {
  recordings: RecordingsService;
  projects: ProjectService;
  jobsRepo: JobsRepo;
  jobs: JobRunner;
}

export function registerRecordingRoutes(app: FastifyInstance, deps: RecordingRouteDeps): void {
  const { recordings, projects, jobsRepo, jobs } = deps;

  app.post('/api/recordings', async (_request, reply) => {
    const session = await recordings.createSession();
    return reply.code(201).send(CreateRecordingResponseSchema.parse(session));
  });

  app.post('/api/recordings/:id/chunks', async (request) => {
    const { id } = request.params as { id: string };
    const part = await request.file();
    if (!part) {
      throw new HttpError(400, 'Falta el chunk. Envía multipart/form-data con el campo "file".');
    }
    return recordings.appendChunk(id, part.file);
  });

  app.post('/api/recordings/:id/finish', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = FinishRecordingBodySchema.parse(request.body ?? {});
    const { video, markers } = await recordings.finish(id, body);

    let project = null;
    if (body.createProject) {
      try {
        project = projects.create({ videoId: video.id, name: body.projectName });
      } catch (error) {
        request.log.warn({ videoId: video.id, err: String(error) }, 'no se pudo crear el proyecto');
      }
    }

    const job = jobsRepo.insert({
      id: randomUUID(),
      type: 'prepare_video',
      videoId: video.id,
    });
    jobs.notifyNewJob();

    return reply.code(201).send(
      FinishRecordingResponseSchema.parse({
        video,
        project,
        markers,
        jobId: job.id,
      }),
    );
  });

  app.delete('/api/recordings/:id', async (request) => {
    const { id } = request.params as { id: string };
    await recordings.cancel(id);
    return { cancelled: true };
  });
}
