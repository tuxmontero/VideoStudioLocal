import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';
import { loadConfig } from './config.js';
import { createLogger } from './logging.js';
import { openDatabase, type Db } from './db/client.js';
import { defaultMigrationsDir, runMigrations } from './db/migrate.js';
import { registerHealthRoute } from './routes/health.js';
import { EventHub } from './ws/hub.js';

export interface AppContext {
  app: FastifyInstance;
  config: Config;
  db: Db;
  hub: EventHub;
}

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

export async function buildApp(options: { config?: Config } = {}): Promise<AppContext> {
  const config = options.config ?? loadConfig();
  const startedAt = Date.now();
  const logger = createLogger(config.LOG_LEVEL);

  const db = openDatabase(join(config.DATA_DIR, 'db', 'videostudio.db'));
  const migrations = runMigrations(db, config.MIGRATIONS_DIR ?? defaultMigrationsDir());
  logger.info({ applied: migrations.applied.length, total: migrations.total }, 'migraciones');

  const app = Fastify({
    // pino.Logger cumple FastifyBaseLogger; el cast fija el genérico de la instancia
    // al valor por defecto y evita que FastifyInstance diverja en childLoggerFactory.
    loggerInstance: logger as unknown as FastifyBaseLogger,
    bodyLimit: 5 * 1024 * 1024,
  });

  const hub = new EventHub();
  app.decorate('hub', hub);

  await app.register(fastifyWebsocket);

  registerHealthRoute(app, { config, db, startedAt });

  // --- WebSocket: progreso de jobs y eventos en vivo -------------------------
  app.register(async (instance) => {
    instance.get('/ws', { websocket: true }, (socket) => {
      socket.send(
        JSON.stringify({ topic: 'system', type: 'connected', payload: null, ts: Date.now() }),
      );
      const unsubscribe = hub.subscribe((event) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
      });
      socket.on('close', unsubscribe);
      socket.on('error', unsubscribe);
    });
  });

  // --- SSE: respuestas en streaming de IA (F6) -------------------------------
  app.get('/api/events/sse', (request, reply) => {
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    reply.raw.write(': conectado\n\n');

    const unsubscribe = hub.subscribe((event) => {
      reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // --- Frontend compilado (producción) ---------------------------------------
  if (existsSync(join(PUBLIC_DIR, 'index.html'))) {
    await app.register(fastifyStatic, { root: PUBLIC_DIR, index: ['index.html'] });

    app.setNotFoundHandler((request, reply) => {
      const url = request.raw.url ?? '/';
      if (url.startsWith('/api') || url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'No encontrado' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((request, reply) =>
      reply.code(404).send({ error: `No encontrado: ${request.method} ${request.url}` }),
    );
  }

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, config, db, hub };
}