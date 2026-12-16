import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { JOB_STATUSES, JOB_TYPES } from '@videostudio/shared';
import type { JobsRepo } from '../db/jobs.js';
import { HttpError } from '../http-error.js';
import type { JobRunner } from '../services/jobs.js';

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
  status: z.enum(JOB_STATUSES).optional(),
  type: z.enum(JOB_TYPES).optional(),
});

interface JobDeps {
  jobsRepo: JobsRepo;
  jobs: JobRunner;
}

export function registerJobRoutes(app: FastifyInstance, deps: JobDeps): void {
  app.get('/api/jobs', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    const { data, total } = deps.jobsRepo.list(query);
    return { data, total, page: query.page, pageSize: query.pageSize };
  });

  app.get('/api/jobs/:id', async (request) => {
    const { id } = request.params as { id: string };
    const job = deps.jobsRepo.byId(id);
    if (!job) throw new HttpError(404, 'Job no encontrado.');
    return job;
  });

  app.post('/api/jobs/:id/cancel', async (request) => {
    const { id } = request.params as { id: string };
    return deps.jobs.cancel(id);
  });

  app.post('/api/jobs/:id/pause', async (request) => {
    const { id } = request.params as { id: string };
    return deps.jobs.pause(id);
  });

  app.post('/api/jobs/:id/resume', async (request) => {
    const { id } = request.params as { id: string };
    return deps.jobs.resume(id);
  });

  app.post('/api/jobs', async (request, reply) => {
    const body = z
      .object({ type: z.enum(JOB_TYPES), videoId: z.string().min(1) })
      .parse(request.body);
    const job = deps.jobsRepo.insert({ id: randomUUID(), type: body.type, videoId: body.videoId });
    deps.jobs.notifyNewJob();
    return reply.code(202).send(job);
  });
}