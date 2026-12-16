import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MediaAssetSchema, MediaListSchema, MediaKindSchema } from '@videostudio/shared';
import { HttpError } from '../http-error.js';
import type { MediaService } from '../services/media.js';

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(60),
  kind: MediaKindSchema.optional(),
  q: z.string().trim().max(120).optional(),
});

export function registerMediaRoutes(
  app: FastifyInstance,
  deps: { media: MediaService },
): void {
  const { media } = deps;

  app.get('/api/media', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    const { data, total } = media.list(query);
    return MediaListSchema.parse({
      data,
      total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.post('/api/media', async (request, reply) => {
    const part = await request.file();
    if (!part) {
      throw new HttpError(
        400,
        'Falta el archivo. Envía multipart/form-data con el campo "file" (png, jpg, webp, gif, mp4, mov, m4v, webm).',
      );
    }
    const asset = await media.ingest({ originalName: part.filename, stream: part.file });
    return reply.code(201).send(MediaAssetSchema.parse(asset));
  });

  app.get('/api/media/:id', async (request) => {
    const { id } = request.params as { id: string };
    return MediaAssetSchema.parse(media.get(id));
  });

  app.delete('/api/media/:id', async (request) => {
    const { id } = request.params as { id: string };
    await media.remove(id);
    return { deleted: true };
  });
}
