import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { HttpError } from './http-error.js';
import type { Config } from './config.js';
import { loadConfig } from './config.js';
import { createLogger } from './logging.js';
import { openDatabase, type Db } from './db/client.js';
import { defaultMigrationsDir, runMigrations } from './db/migrate.js';
import { createAIProvidersRepo } from './db/ai-providers.js';
import { createAutomationsRepo } from './db/automations.js';
import { createCutsRepo } from './db/edl-cuts.js';
import { createExportsRepo } from './db/exports.js';
import { createHardwareRepo } from './db/hardware.js';
import { createJobsRepo } from './db/jobs.js';
import { createMarkersRepo } from './db/markers.js';
import { createMediaRepo } from './db/media.js';
import { createOutputSettingsRepo } from './db/output-settings.js';
import { createOverlaysRepo } from './db/overlays.js';
import { createProjectsRepo } from './db/projects.js';
import { createScriptsRepo } from './db/scripts.js';
import { createSettingsRepo } from './db/settings.js';
import { createSilencesRepo } from './db/silences.js';
import { createSubtitleStylesRepo } from './db/subtitle-styles.js';
import { createSuggestionsRepo } from './db/suggestions.js';
import { createTranscriptsRepo } from './db/transcripts.js';
import { createVersionsRepo } from './db/versions.js';
import { createWatchImportsRepo } from './db/watch-imports.js';
import { createVideosRepo } from './db/videos.js';
import { createFfprobe } from './media/ffprobe.js';
import { registerAIRoutes } from './routes/ai.js';
import { registerAutomationRoutes } from './routes/automations.js';
import { registerExportRoutes } from './routes/exports.js';
import { registerHealthRoute } from './routes/health.js';
import { registerHardwareRoutes } from './routes/hardware.js';
import { registerJobRoutes } from './routes/jobs.js';
import { registerMarkerRoutes } from './routes/markers.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerRecordingRoutes } from './routes/recordings.js';
import { registerScriptRoutes } from './routes/scripts.js';
import { registerVideoRoutes } from './routes/videos.js';
import { planEncoder } from './services/encoder-plan.js';
import { FfmpegRunner } from './services/ffmpeg-runner.js';
import { HardwareService } from './services/hardware.js';
import { JobRunner } from './services/jobs.js';
import { LaneScheduler } from './services/lane-scheduler.js';
import { createPrepareVideoHandler } from './services/prepare-video.js';
import { ProjectService } from './services/projects.js';
import { AIProviderService } from './services/ai/providers.js';
import { SuggestionsService } from './services/ai/suggestions.js';
import { AutomationService, createAutoEditHandler } from './services/automation.js';
import { createExportHandler, ExportsService } from './services/exports.js';
import { MarkersService } from './services/markers.js';
import { MediaService } from './services/media.js';
import { OutputService } from './services/output.js';
import { RecordingsService } from './services/recordings.js';
import { RemotionRenderWorker } from './services/render-worker-client.js';
import { createDetectSilenceHandler } from './services/silence.js';
import { ScriptsService } from './services/scripts.js';
import { SubtitleStylesService } from './services/subtitle-styles.js';
import { createTranscribeHandler } from './services/transcribe.js';
import { TranscriptService } from './services/transcripts.js';
import { VideoService } from './services/videos.js';
import { WatchService } from './services/watch.js';
import { WhisperClient } from './services/whisper-client.js';
import { EventHub } from './ws/hub.js';

export interface AppServices {
  hardware: HardwareService;
  videos: VideoService;
  projects: ProjectService;
  jobs: JobRunner;
  jobsRepo: ReturnType<typeof createJobsRepo>;
  videosRepo: ReturnType<typeof createVideosRepo>;
}

export interface AppContext {
  app: FastifyInstance;
  config: Config;
  db: Db;
  hub: EventHub;
  services: AppServices;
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

  // --- Servicios ------------------------------------------------------------
  const hardwareRepo = createHardwareRepo(db);
  const videosRepo = createVideosRepo(db);
  const jobsRepo = createJobsRepo(db);
  const projectsRepo = createProjectsRepo(db);
  const cutsRepo = createCutsRepo(db);
  const versionsRepo = createVersionsRepo(db);
  const silencesRepo = createSilencesRepo(db);
  const transcriptsRepo = createTranscriptsRepo(db);
  const exportsRepo = createExportsRepo(db);
  const outputSettingsRepo = createOutputSettingsRepo(db);
  const subtitleStylesRepo = createSubtitleStylesRepo(db);
  const mediaRepo = createMediaRepo(db);
  const overlaysRepo = createOverlaysRepo(db);
  const markersRepo = createMarkersRepo(db);
  const scriptsRepo = createScriptsRepo(db);
  const aiProvidersRepo = createAIProvidersRepo(db);
  const suggestionsRepo = createSuggestionsRepo(db);
  const automationsRepo = createAutomationsRepo(db);
  const watchImportsRepo = createWatchImportsRepo(db);
  const settingsRepo = createSettingsRepo(db);
  const scheduler = new LaneScheduler(() => hardwareRepo.lanes());
  const hardware = new HardwareService({
    config,
    repo: hardwareRepo,
    hub,
    logger,
    inUse: () => scheduler.snapshot(),
  });
  const ffprobe = createFfprobe(config.FFPROBE_PATH);
  const ffmpeg = new FfmpegRunner(config.FFMPEG_PATH);
  const videos = new VideoService({ config, repo: videosRepo, probe: ffprobe, logger });
  const prepareVideo = createPrepareVideoHandler({
    config,
    repo: videosRepo,
    probe: ffprobe,
    runner: ffmpeg,
    logger,
  });
  const projects = new ProjectService({
    db,
    projects: projectsRepo,
    cuts: cutsRepo,
    versions: versionsRepo,
    silences: silencesRepo,
    transcripts: transcriptsRepo,
    overlays: overlaysRepo,
    media: mediaRepo,
    videos: videosRepo,
    logger,
  });
  const media = new MediaService({
    config,
    repo: mediaRepo,
    overlays: overlaysRepo,
    ffmpeg,
    probe: ffprobe,
    logger,
    watermarkUsers: (mediaId) => outputSettingsRepo.projectsUsingWatermark(mediaId).length,
  });
  const recordings = new RecordingsService({
    config,
    db,
    videos: videosRepo,
    markers: markersRepo,
    probe: ffprobe,
    ffmpeg,
    logger,
  });
  const markers = new MarkersService({
    markers: markersRepo,
    videos: videosRepo,
    projects,
  });
  const scripts = new ScriptsService(scriptsRepo);
  const aiProviders = new AIProviderService({
    config,
    repo: aiProvidersRepo,
    logger,
  });
  const suggestions = new SuggestionsService({
    projects: projectsRepo,
    projectService: projects,
    providers: aiProviders,
    suggestions: suggestionsRepo,
    transcripts: transcriptsRepo,
    markers: markersRepo,
    media: mediaRepo,
    logger,
  });
  const transcripts = new TranscriptService({ transcripts: transcriptsRepo, videos: videosRepo });
  const whisper = new WhisperClient({
    baseUrl: config.WHISPER_URL,
    timeoutMs: config.WHISPER_TIMEOUT_MS,
    logger,
  });
  const transcribe = createTranscribeHandler({
    jobsRepo,
    videos: videosRepo,
    transcripts: transcriptsRepo,
    client: whisper,
    logger,
    onTranscriptSaved: (videoId) => projects.refreshOverlaysForVideo(videoId),
  });
  const outputs = new OutputService({
    config,
    outputs: outputSettingsRepo,
    projects: projectsRepo,
    media: mediaRepo,
    logger,
  });
  const styles = new SubtitleStylesService(subtitleStylesRepo);
  const exportsService = new ExportsService({
    config,
    projects: projectsRepo,
    cuts: cutsRepo,
    videos: videosRepo,
    transcripts: transcriptsRepo,
    overlays: overlaysRepo,
    media: mediaRepo,
    exports: exportsRepo,
    outputs,
    jobsRepo,
    logger,
  });
  const renderWorker = new RemotionRenderWorker({ logger });
  const exportVideo = createExportHandler({
    config,
    exports: exportsRepo,
    jobsRepo,
    ffmpeg,
    probe: ffprobe,
    renderWorker,
    logger,
  });
  const automation = new AutomationService({
    projects: projectsRepo,
    videos: videosRepo,
    transcripts: transcriptsRepo,
    automations: automationsRepo,
    outputs,
    jobsRepo,
    logger,
  });
  const autoEdit = createAutoEditHandler({
    config,
    db,
    projects: projectsRepo,
    videos: videosRepo,
    transcripts: transcriptsRepo,
    silences: silencesRepo,
    projectService: projects,
    outputs,
    exportsService,
    jobsRepo,
    ffmpeg,
    logger,
  });
  const detectSilence = createDetectSilenceHandler({
    config,
    projects: projectsRepo,
    videos: videosRepo,
    silences: silencesRepo,
    jobsRepo,
    runner: ffmpeg,
    logger,
  });

  const proxyRequest = {
    kind: 'proxy' as const,
    codec: 'h264' as const,
    height: config.PROXY_HEIGHT,
    quality: 26,
    // Los proxies van a 30 fps (los WebM de MediaRecorder traen timebase de 1 ms).
    filter: `fps=30,scale=-2:${config.PROXY_HEIGHT}`,
    forceCpu: config.FORCE_CPU,
  };

  const jobs = new JobRunner({
    repo: jobsRepo,
    hub,
    logger,
    handlers: {
      prepare_video: prepareVideo,
      detect_silence: detectSilence,
      transcribe,
      export_video: exportVideo,
      auto_edit: autoEdit,
    },
    // La detección solo decodifica audio y la transcripción es un flujo HTTP:
    // ninguno reserva carril de encoder. Una sola transcripción a la vez (VRAM).
    planStart: (job) => {
      if (job.type === 'detect_silence' || job.type === 'auto_edit') {
        return { ok: true, decision: null };
      }
      if (job.type === 'transcribe') {
        if (jobs.activeType('transcribe') > 0) {
          return { ok: false, reason: 'lanes-busy', detail: 'Ya hay una transcripción en curso.' };
        }
        return { ok: true, decision: null };
      }
      if (job.type === 'export_video') {
        return planEncoder(
          {
            kind: 'export',
            codec: 'h264',
            quality: 23,
            forceCpu: config.FORCE_CPU,
          },
          hardware.capabilities(),
          hardware.lanes(),
          scheduler.snapshot(),
        );
      }
      return planEncoder(
        proxyRequest,
        hardware.capabilities(),
        hardware.lanes(),
        scheduler.snapshot(),
      );
    },
    pausable: (job) => job.type !== 'transcribe',
    tryAcquire: (lane) => scheduler.tryAcquire(lane),
    maxConcurrent: () =>
      Math.max(
        1,
        hardware
          .lanes()
          .filter((lane) => lane.enabled)
          .reduce((sum, lane) => sum + lane.concurrency, 0),
      ),
  });

  const watch = new WatchService({
    config,
    videoService: videos,
    projects,
    jobsRepo,
    jobs,
    imports: watchImportsRepo,
    settings: settingsRepo,
    logger,
  });

  const services: AppServices = {
    hardware,
    videos,
    projects,
    jobs,
    jobsRepo,
    videosRepo,
  };

  await app.register(fastifyWebsocket);

  // Subidas en streaming: el límite lo aplica multipart, no el bodyLimit de JSON.
  await app.register(multipart, {
    limits: {
      fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
      files: 1,
      fields: 4,
      parts: 8,
    },
  });

  // --- Manejo de errores homogéneo -----------------------------------------
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: 'Datos inválidos',
        issues: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ error: error.message, ...(error.details ?? {}) });
    }
    // FastifyError y los errores de multipart llegan aquí como unknown.
    const fallback = error as { statusCode?: number; message?: string };
    const status =
      typeof fallback.statusCode === 'number' && fallback.statusCode >= 400
        ? fallback.statusCode
        : 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'error no controlado');
      return reply.code(500).send({ error: 'Error interno del servidor.' });
    }
    return reply.code(status).send({ error: fallback.message ?? 'Petición inválida.' });
  });

  registerHealthRoute(app, { config, db, startedAt });
  registerHardwareRoutes(app, { hardware, logger });
  registerVideoRoutes(app, { config, videos, transcripts, jobsRepo, jobs });
  registerMediaRoutes(app, { media });
  registerRecordingRoutes(app, { recordings, projects, jobsRepo, jobs });
  registerMarkerRoutes(app, { markers });
  registerScriptRoutes(app, { scripts });
  registerAIRoutes(app, { providers: aiProviders, suggestions });
  registerAutomationRoutes(app, { automation, watch, jobs });
  registerProjectRoutes(app, { projects, jobsRepo, jobs });
  registerExportRoutes(app, {
    config,
    rootDir: config.DATA_DIR,
    exports: exportsService,
    outputs,
    styles,
    projects,
    probe: ffprobe,
    jobs,
  });
  registerJobRoutes(app, { jobsRepo, jobs });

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

  // --- Frontend compilado (producción) --------------------------------------
  if (existsSync(join(PUBLIC_DIR, 'index.html'))) {
    await app.register(fastifyStatic, { root: PUBLIC_DIR, index: ['index.html'] });
  }

  // --- Proxies y miniaturas: solo lectura, con Range para el <video> --------
  mkdirSync(join(config.DATA_DIR, 'proxies'), { recursive: true });
  await app.register(fastifyStatic, {
    root: join(config.DATA_DIR, 'proxies'),
    prefix: '/media/',
    decorateReply: false,
    index: false,
    list: false,
    cacheControl: true,
    maxAge: '1h',
  });

  // --- Originales (solo el render de Remotion los lee) y exports finales ----
  mkdirSync(join(config.DATA_DIR, 'uploads'), { recursive: true });
  mkdirSync(join(config.DATA_DIR, 'exports'), { recursive: true });
  await app.register(fastifyStatic, {
    root: join(config.DATA_DIR, 'uploads'),
    prefix: '/original/',
    decorateReply: false,
    index: false,
    list: false,
    cacheControl: false,
  });
  await app.register(fastifyStatic, {
    root: join(config.DATA_DIR, 'exports'),
    prefix: '/exports/',
    decorateReply: false,
    index: false,
    list: false,
    cacheControl: true,
    maxAge: '1h',
  });

  // --- Biblioteca de medios: solo lectura, con Range ------------------------
  mkdirSync(join(config.DATA_DIR, 'media', 'library'), { recursive: true });
  await app.register(fastifyStatic, {
    root: join(config.DATA_DIR, 'media', 'library'),
    prefix: '/library/',
    decorateReply: false,
    index: false,
    list: false,
    cacheControl: true,
    maxAge: '1h',
  });

  if (existsSync(join(PUBLIC_DIR, 'index.html'))) {
    app.setNotFoundHandler((request, reply) => {
      const url = request.raw.url ?? '/';
      if (url.startsWith('/api') || url.startsWith('/ws') || url.startsWith('/media')) {
        return reply.code(404).send({ error: 'No encontrado' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((request, reply) =>
      reply.code(404).send({ error: `No encontrado: ${request.method} ${request.url}` }),
    );
  }

  // --- Ciclo de vida --------------------------------------------------------
  app.addHook('onReady', async () => {
    const orphanExports = exportsRepo.markOrphansInterrupted();
    if (orphanExports > 0) {
      logger.warn({ orphanExports }, 'exports interrumpidos por reinicio marcados');
    }
    jobs.start();
    watch.start();
    hardware.ensureProbe();
  });

  app.addHook('onClose', async () => {
    watch.stop();
    jobs.shutdown();
    db.close();
  });

  return { app, config, db, hub, services };
}