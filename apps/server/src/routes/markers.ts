import type { FastifyInstance } from 'fastify';
import {
  CreateMarkerBodySchema,
  CutFromMarkerBodySchema,
  MarkerListSchema,
  MarkerSchema,
  ProjectDetailSchema,
  UpdateMarkerBodySchema,
} from '@videostudio/shared';
import type { MarkersService } from '../services/markers.js';

export function registerMarkerRoutes(
  app: FastifyInstance,
  deps: { markers: MarkersService },
): void {
  const { markers } = deps;

  app.get('/api/videos/:id/markers', async (request) => {
    const { id } = request.params as { id: string };
    const data = markers.listByVideo(id);
    return MarkerListSchema.parse({ data, total: data.length });
  });

  app.post('/api/videos/:id/markers', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = CreateMarkerBodySchema.parse(request.body);
    return reply.code(201).send(MarkerSchema.parse(markers.create(id, body)));
  });

  app.patch('/api/markers/:id', async (request) => {
    const { id } = request.params as { id: string };
    const body = UpdateMarkerBodySchema.parse(request.body);
    return MarkerSchema.parse(markers.update(id, body));
  });

  app.delete('/api/markers/:id', async (request) => {
    const { id } = request.params as { id: string };
    markers.remove(id);
    return { deleted: true };
  });

  app.post('/api/projects/:id/markers/:markerId/cut', async (request, reply) => {
    const { id, markerId } = request.params as { id: string; markerId: string };
    const body = CutFromMarkerBodySchema.parse(request.body ?? {});
    const detail = markers.cutFromMarker(id, markerId, body);
    return reply.code(201).send(ProjectDetailSchema.parse(detail));
  });
}
