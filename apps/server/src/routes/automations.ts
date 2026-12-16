import type { FastifyInstance } from 'fastify';
import {
  AutoEditConfigSchema,
  AutoEditStateSchema,
  RunAutoEditResponseSchema,
  WatchImportListSchema,
  WatchSettingsSchema,
  WatchStateSchema,
} from '@videostudio/shared';
import type { AutomationService } from '../services/automation.js';
import type { JobRunner } from '../services/jobs.js';
import type { WatchService } from '../services/watch.js';

interface AutomationRouteDeps {
  automation: AutomationService;
  watch: WatchService;
  jobs: JobRunner;
}

export function registerAutomationRoutes(
  app: FastifyInstance,
  deps: AutomationRouteDeps,
): void {
  const { automation, watch, jobs } = deps;

  // --- Receta de autoedición por proyecto -----------------------------------

  app.get('/api/projects/:id/automation', async (request) => {
    const { id } = request.params as { id: string };
    return AutoEditStateSchema.parse({ config: automation.getConfig(id) });
  });

  app.put('/api/projects/:id/automation', async (request) => {
    const { id } = request.params as { id: string };
    const config = AutoEditConfigSchema.parse(request.body);
    return AutoEditStateSchema.parse({ config: automation.updateConfig(id, config) });
  });

  app.post('/api/projects/:id/automation/run', async (request, reply) => {
    const { id } = request.params as { id: string };
    const jobId = automation.run(id);
    jobs.notifyNewJob();
    return reply.code(202).send(RunAutoEditResponseSchema.parse({ jobId }));
  });

  // --- Carpeta vigilada -----------------------------------------------------

  app.get('/api/watch', async () => WatchStateSchema.parse(watch.getState()));

  app.put('/api/watch', async (request) => {
    const settings = WatchSettingsSchema.parse(request.body);
    return WatchStateSchema.parse(watch.updateSettings(settings));
  });

  app.get('/api/watch/imports', async () => {
    const data = watch.listImports(100);
    return WatchImportListSchema.parse({ data, total: data.length });
  });
}
