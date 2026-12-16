import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  BulkToggleCutsBodySchema,
  CreateCutBodySchema,
  CreateProjectBodySchema,
  CreateOverlayBodySchema,
  CutBatchResponseSchema,
  CutFromFillersBodySchema,
  CutFromTextBodySchema,
  JobAcceptedSchema,
  ProjectDetailSchema,
  ProjectListSchema,
  ProjectVersionListSchema,
  SilenceApplyBodySchema,
  SilenceDetectBodySchema,
  UpdateCutBodySchema,
  UpdateOverlayBodySchema,
  UpdateProjectBodySchema,
} from '@videostudio/shared';
import type { JobsRepo } from '../db/jobs.js';
import type { JobRunner } from '../services/jobs.js';
import type { ProjectService } from '../services/projects.js';

interface ProjectDeps {
  projects: ProjectService;
  jobsRepo: JobsRepo;
  jobs: JobRunner;
}

/** El contrato zod es también el de salida: si algo no encaja, falla aquí. */
const detailOf = (service: ProjectService, id: string, detail?: unknown) =>
  ProjectDetailSchema.parse(detail ?? service.detail(id));

export function registerProjectRoutes(app: FastifyInstance, deps: ProjectDeps): void {
  const { projects, jobsRepo, jobs } = deps;

  app.get('/api/projects', async () => {
    const data = projects.list();
    return ProjectListSchema.parse({ data, total: data.length });
  });

  app.post('/api/projects', async (request, reply) => {
    const body = CreateProjectBodySchema.parse(request.body);
    return reply.code(201).send(ProjectDetailSchema.parse(projects.create(body)));
  });

  app.get('/api/projects/:id', async (request) => {
    const { id } = request.params as { id: string };
    return detailOf(projects, id);
  });

  app.patch('/api/projects/:id', async (request) => {
    const { id } = request.params as { id: string };
    const body = UpdateProjectBodySchema.parse(request.body);
    return projects.update(id, body);
  });

  app.delete('/api/projects/:id', async (request) => {
    const { id } = request.params as { id: string };
    projects.remove(id);
    return { deleted: true };
  });

  // --- Cortes --------------------------------------------------------------

  app.post('/api/projects/:id/cuts', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = CreateCutBodySchema.parse(request.body);
    projects.addCut(id, body);
    return reply.code(201).send(detailOf(projects, id));
  });

  app.patch('/api/projects/:id/cuts/:cutId', async (request) => {
    const { id, cutId } = request.params as { id: string; cutId: string };
    const body = UpdateCutBodySchema.parse(request.body);
    projects.updateCut(id, cutId, body);
    return detailOf(projects, id);
  });

  app.delete('/api/projects/:id/cuts/:cutId', async (request) => {
    const { id, cutId } = request.params as { id: string; cutId: string };
    projects.deleteCut(id, cutId);
    return detailOf(projects, id);
  });

  app.post('/api/projects/:id/cuts/bulk', async (request) => {
    const { id } = request.params as { id: string };
    const body = BulkToggleCutsBodySchema.parse(request.body);
    projects.bulkToggle(id, body.ids, body.enabled);
    return detailOf(projects, id);
  });

  // --- Cortes desde transcripción (F3) --------------------------------------

  app.post('/api/projects/:id/cuts/from-text', async (request) => {
    const { id } = request.params as { id: string };
    const body = CutFromTextBodySchema.parse(request.body);
    const result = projects.addCutFromText(id, body);
    return CutBatchResponseSchema.parse(result);
  });

  app.post('/api/projects/:id/cuts/from-fillers', async (request) => {
    const { id } = request.params as { id: string };
    const body = CutFromFillersBodySchema.parse(request.body ?? {});
    const result = projects.removeFillers(id, body);
    return CutBatchResponseSchema.parse(result);
  });

  // --- Overlays y anotaciones (F4b) ----------------------------------------

  app.get('/api/projects/:id/overlays', async (request) => {
    const { id } = request.params as { id: string };
    const data = projects.overlays(id);
    return { data, total: data.length };
  });

  app.post('/api/projects/:id/overlays', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = CreateOverlayBodySchema.parse(request.body);
    const detail = projects.createOverlay(id, body);
    return reply.code(201).send(ProjectDetailSchema.parse(detail));
  });

  app.patch('/api/projects/:id/overlays/:overlayId', async (request) => {
    const { id, overlayId } = request.params as { id: string; overlayId: string };
    const body = UpdateOverlayBodySchema.parse(request.body);
    return detailOf(projects, id, projects.updateOverlay(id, overlayId, body));
  });

  app.delete('/api/projects/:id/overlays/:overlayId', async (request) => {
    const { id, overlayId } = request.params as { id: string; overlayId: string };
    projects.deleteOverlay(id, overlayId);
    return detailOf(projects, id);
  });

  // --- Silencios -----------------------------------------------------------

  app.get('/api/projects/:id/silences', async (request) => {
    const { id } = request.params as { id: string };
    const data = projects.silences(id);
    return { data, total: data.length };
  });

  app.post('/api/projects/:id/silences/detect', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = SilenceDetectBodySchema.parse(request.body ?? {});
    const project = projects.detail(id);

    const job = jobsRepo.insert({
      id: randomUUID(),
      type: 'detect_silence',
      videoId: project.videoId,
      payloadJson: JSON.stringify({ projectId: id, preset: body.preset, noiseDb: body.noiseDb }),
    });
    jobs.notifyNewJob();
    return reply.code(202).send(JobAcceptedSchema.parse({ jobId: job.id, status: 'queued' }));
  });

  app.post('/api/projects/:id/silences/:detectionId/apply', async (request) => {
    const { id, detectionId } = request.params as { id: string; detectionId: string };
    const body = SilenceApplyBodySchema.parse(request.body ?? {});
    projects.applySilence(id, detectionId, body.rangeIndexes);
    return detailOf(projects, id);
  });

  // --- Historial -----------------------------------------------------------

  app.get('/api/projects/:id/versions', async (request) => {
    const { id } = request.params as { id: string };
    const data = projects.versions(id);
    return ProjectVersionListSchema.parse({ data, total: data.length });
  });

  app.post('/api/projects/:id/versions/:versionId/restore', async (request) => {
    const { id, versionId } = request.params as { id: string; versionId: string };
    projects.restore(id, versionId);
    return detailOf(projects, id);
  });
}
