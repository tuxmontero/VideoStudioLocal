import type { FastifyInstance } from 'fastify';
import { HardwareStateSchema, LaneUpdateSchema } from '@videostudio/shared';
import type { Logger } from 'pino';
import type { HardwareService } from '../services/hardware.js';

interface HardwareDeps {
  hardware: HardwareService;
  logger: Logger;
}

export function registerHardwareRoutes(app: FastifyInstance, deps: HardwareDeps): void {
  app.get('/api/hardware', async () => HardwareStateSchema.parse(deps.hardware.state()));

  app.post('/api/hardware/probe', async (_request, reply) => {
    if (deps.hardware.isProbing) {
      return reply.code(409).send({ error: 'Ya hay un sondeo de hardware en curso.' });
    }
    // El sondeo tarda: se responde 202 y el resultado llega por WS.
    void deps.hardware.probe().catch((error: unknown) => {
      deps.logger.warn({ error: String(error) }, 'sondeo de hardware fallido');
    });
    return reply.code(202).send({ status: 'started' });
  });

  app.patch('/api/hardware/lanes', async (request) => {
    const update = LaneUpdateSchema.parse(request.body);
    return { lanes: deps.hardware.updateLanes(update) };
  });
}