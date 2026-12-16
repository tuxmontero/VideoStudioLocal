import type { FastifyInstance } from 'fastify';
import {
  CreateScriptBodySchema,
  ScriptListSchema,
  ScriptSchema,
  UpdateScriptBodySchema,
} from '@videostudio/shared';
import type { ScriptsService } from '../services/scripts.js';

export function registerScriptRoutes(
  app: FastifyInstance,
  deps: { scripts: ScriptsService },
): void {
  const { scripts } = deps;

  app.get('/api/scripts', async () => {
    const data = scripts.list();
    return ScriptListSchema.parse({ data, total: data.length });
  });

  app.post('/api/scripts', async (request, reply) => {
    const body = CreateScriptBodySchema.parse(request.body);
    return reply.code(201).send(ScriptSchema.parse(scripts.create(body)));
  });

  app.patch('/api/scripts/:id', async (request) => {
    const { id } = request.params as { id: string };
    const body = UpdateScriptBodySchema.parse(request.body);
    return ScriptSchema.parse(scripts.update(id, body));
  });

  app.delete('/api/scripts/:id', async (request) => {
    const { id } = request.params as { id: string };
    scripts.remove(id);
    return { deleted: true };
  });
}
