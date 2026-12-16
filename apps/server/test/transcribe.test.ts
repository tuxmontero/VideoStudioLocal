import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import type { Job, JobType, WhisperWord } from '@videostudio/shared';
import { openDatabase, type Db } from '../src/db/client.js';
import { createCutsRepo } from '../src/db/edl-cuts.js';
import { createJobsRepo, type JobsRepo } from '../src/db/jobs.js';
import { createMediaRepo } from '../src/db/media.js';
import { createOverlaysRepo } from '../src/db/overlays.js';
import { createProjectsRepo } from '../src/db/projects.js';
import { createSilencesRepo } from '../src/db/silences.js';
import { createTranscriptsRepo, type TranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo } from '../src/db/versions.js';
import { createVideosRepo } from '../src/db/videos.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import { JobRunner } from '../src/services/jobs.js';
import { ProjectService } from '../src/services/projects.js';
import { createTranscribeHandler } from '../src/services/transcribe.js';
import { TranscriptService } from '../src/services/transcripts.js';
import { WhisperClient } from '../src/services/whisper-client.js';
import type { EventHub } from '../src/ws/hub.js';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const hub = {
  broadcast: () => undefined,
  subscribe: () => () => undefined,
} as unknown as EventHub;

const VIDEO_ID = 'video-1';

const words: WhisperWord[] = [
  { word: 'Eh,', startMs: 500, endMs: 700, probability: 0.9 },
  { word: 'hola', startMs: 800, endMs: 1200, probability: 0.95 },
  { word: 'este', startMs: 1500, endMs: 1800, probability: 0.8 },
  { word: 'mundo', startMs: 3200, endMs: 3800, probability: 0.99 },
];

const waitFor = async (fn: () => boolean, timeoutMs = 2000): Promise<void> => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('Tiempo de espera agotado.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const statusOf = (fn: () => unknown): number => {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error.statusCode;
    throw error;
  }
  return 200;
};

describe('TranscriptsRepo', () => {
  let db: Db;
  let transcripts: TranscriptsRepo;
  let videos: ReturnType<typeof createVideosRepo>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    runMigrations(db);
    transcripts = createTranscriptsRepo(db);
    videos = createVideosRepo(db);
    videos.insert({
      id: VIDEO_ID,
      originalPath: 'uploads/video-1/original.mp4',
      originalName: 'Toma.mp4',
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      durationMs: 10_000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      rotation: 0,
      probeJson: null,
      status: 'ready',
    });
  });

  it('guarda palabras y las reemplaza en bloque', () => {
    const header = transcripts.replace({
      id: 'tr-1',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10_000,
      words: words.map((word) => ({ ...word, isFiller: false })),
    });
    expect(header.wordCount).toBe(4);
    expect(header.text).toBe('Eh, hola este mundo');
    expect(transcripts.words(VIDEO_ID).map((word) => word.idx)).toEqual([0, 1, 2, 3]);

    const replaced = transcripts.replace({
      id: 'tr-2',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 9000,
      words: [{ word: 'nuevo', startMs: 0, endMs: 300, probability: null, isFiller: false }],
    });
    expect(replaced.id).toBe('tr-2');
    expect(transcripts.words(VIDEO_ID)).toHaveLength(1);
    expect(transcripts.byVideo(VIDEO_ID)?.wordCount).toBe(1);
    expect(transcripts.deleteByVideo(VIDEO_ID)).toBe(true);
    expect(transcripts.byVideo(VIDEO_ID)).toBeNull();
  });

  it('corrige palabras conservando tiempos y recalcula frases y muletillas', () => {
    transcripts.replace({
      id: 'tr-3',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10_000,
      words: words.map((word, index) => ({ ...word, isFiller: index === 0 || index === 2 })),
    });
    const changed = transcripts.updateWords(VIDEO_ID, [
      { idx: 1, word: 'ola' },
      { idx: 2, word: 'queso' },
    ]);
    expect(changed).toBe(true);
    const saved = transcripts.words(VIDEO_ID);
    expect(saved.map((word) => word.word)).toEqual(['Eh,', 'ola', 'queso', 'mundo']);
    expect(saved.map((word) => [word.startMs, word.endMs])).toEqual([
      [500, 700],
      [800, 1200],
      [1500, 1800],
      [3200, 3800],
    ]);
    expect(saved.map((word) => word.isFiller)).toEqual([true, false, false, false]);
    expect(transcripts.byVideo(VIDEO_ID)?.text).toBe('Eh, ola queso mundo');

    const service = new TranscriptService({ transcripts, videos });
    const updated = service.updateWords(VIDEO_ID, [{ idx: 3, word: 'mundo!' }]);
    expect(updated.text).toBe('Eh, ola queso mundo!');
    expect(updated.phrases.map((phrase) => phrase.text)).toContain('mundo!');
    expect(statusOf(() => service.updateWords(VIDEO_ID, [{ idx: 99, word: 'x' }]))).toBe(400);
    expect(statusOf(() => service.updateWords('otro', [{ idx: 0, word: 'x' }]))).toBe(404);
  });
});

describe('Job transcribe', () => {
  let db: Db;
  let jobsRepo: JobsRepo;
  let transcripts: TranscriptsRepo;
  let service: ProjectService;

  beforeEach(() => {
    db = openDatabase(':memory:');
    runMigrations(db);
    const videos = createVideosRepo(db);
    videos.insert({
      id: VIDEO_ID,
      originalPath: 'uploads/video-1/original.mp4',
      originalName: 'Toma.mp4',
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      durationMs: 10_000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      rotation: 0,
      probeJson: null,
      status: 'ready',
    });
    jobsRepo = createJobsRepo(db);
    transcripts = createTranscriptsRepo(db);
    service = new ProjectService({
      db,
      projects: createProjectsRepo(db),
      cuts: createCutsRepo(db),
      versions: createVersionsRepo(db),
      silences: createSilencesRepo(db),
      transcripts,
      overlays: createOverlaysRepo(db),
      media: createMediaRepo(db),
      videos,
      logger,
    });
  });

  it('guarda la transcripción con muletillas marcadas y reemplaza la anterior', async () => {
    const job = jobsRepo.insert({
      id: 'job-1',
      type: 'transcribe',
      videoId: VIDEO_ID,
      payloadJson: JSON.stringify({ videoId: VIDEO_ID, language: 'es' }),
    });
    const stages: string[] = [];
    const client = {
      transcribe: async (options: {
        path: string;
        onProgress: (percent: number, stage: string) => void;
      }) => {
        expect(options.path).toBe('uploads/video-1/original.mp4');
        options.onProgress(50, 'tramo 1');
        return { language: 'es', model: 'small', durationMs: 10_000, words };
      },
    };
    const handler = createTranscribeHandler({
      jobsRepo,
      videos: createVideosRepo(db),
      transcripts,
      client: client as unknown as WhisperClient,
      logger,
    });

    await handler({
      job: job as Job,
      signal: new AbortController().signal,
      progress: (percent, stage) => stages.push(`${percent}:${stage}`),
      decision: null,
      releaseLane: () => undefined,
      registerProcess: () => undefined,
    });

    const saved = transcripts.words(VIDEO_ID);
    expect(saved).toHaveLength(4);
    expect(saved.map((word) => word.isFiller)).toEqual([true, false, true, false]);
    expect(stages).toEqual(['2:preparando', '50:tramo 1', '96:guardando', '100:listo']);
  });

  it('si se cancela no guarda transcripción parcial', async () => {
    const job = jobsRepo.insert({
      id: 'job-2',
      type: 'transcribe',
      videoId: VIDEO_ID,
      payloadJson: JSON.stringify({ videoId: VIDEO_ID }),
    });
    const controller = new AbortController();
    const client = {
      transcribe: ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Transcripción cancelada.')));
        }),
    };
    const handler = createTranscribeHandler({
      jobsRepo,
      videos: createVideosRepo(db),
      transcripts,
      client: client as unknown as WhisperClient,
      logger,
    });

    const pending = handler({
      job: job as Job,
      signal: controller.signal,
      progress: () => undefined,
      decision: null,
      releaseLane: () => undefined,
      registerProcess: () => undefined,
    });
    controller.abort();
    await expect(pending).rejects.toThrow('Transcripción cancelada.');
    expect(transcripts.byVideo(VIDEO_ID)).toBeNull();
  });

  it('cortes desde texto y muletillas respetan rango, duplicados y snapshots', () => {
    const project = service.create({ videoId: VIDEO_ID });
    let savedId = 'tr-1';
    transcripts.replace({
      id: savedId,
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10_000,
      words: words.map((word) => ({ ...word, isFiller: false })),
    });
    // Volver a guardar con muletillas marcadas como lo haría el job.
    transcripts.replace({
      id: savedId,
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10_000,
      words: words.map((word, index) => ({ ...word, isFiller: index === 0 || index === 2 })),
    });

    // Selección "hola este": 800..1800 con padding 80, acotado por vecinos.
    const textCut = service.addCutFromText(project.id, {
      startIndex: 1,
      endIndex: 2,
      paddingMs: 50,
    });
    expect(textCut.created).toBe(1);
    expect(textCut.project.cuts).toHaveLength(1);
    expect(textCut.project.cuts[0]).toMatchObject({
      sourceInMs: 750,
      sourceOutMs: 1850,
      reason: 'text_selection',
    });
    expect(textCut.project.timeline.outputDurationMs).toBe(8900);

    const duplicate = service.addCutFromText(project.id, { startIndex: 1, endIndex: 2 });
    expect(duplicate.created).toBe(0);
    expect(duplicate.skipped).toBe(1);
    expect(duplicate.project.cuts).toHaveLength(1);
    expect(statusOf(() => service.addCutFromText(project.id, { startIndex: 3, endIndex: 1 }))).toBe(400);

    // Muletillas: "Eh," (500-700) y "este" (1500-1800). La segunda está cubierta
    // parcialmente por el corte de texto (750-1850) pero no por completo → se crea.
    // En este caso "este" 1500-1800 sí queda dentro de 750-1850 → se omite.
    const first = service.removeFillers(project.id, {});
    expect(first.created).toBe(1);
    expect(first.skipped).toBe(1);
    expect(first.project.cuts.filter((cut) => cut.reason === 'filler')).toHaveLength(1);
    expect(first.project.cuts.find((cut) => cut.reason === 'filler')).toMatchObject({
      sourceInMs: 500,
      sourceOutMs: 700,
    });

    const second = service.removeFillers(project.id, {});
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(2);
    expect(second.project.cuts).toHaveLength(2);
    // creación + corte por texto + muletillas; la segunda pasada no deja versión
    expect(service.versions(project.id)).toHaveLength(3);
  });

  it('from-fillers con índices rechaza índices que no son muletilla', () => {
    const project = service.create({ videoId: VIDEO_ID });
    transcripts.replace({
      id: 'tr-2',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10_000,
      words: words.map((word, index) => ({ ...word, isFiller: index === 0 || index === 2 })),
    });
    expect(statusOf(() => service.removeFillers(project.id, { wordIndexes: [1] }))).toBe(400);
    expect(statusOf(() => service.removeFillers(project.id, { wordIndexes: [9] }))).toBe(400);
    const onlyFirst = service.removeFillers(project.id, { wordIndexes: [0] });
    expect(onlyFirst.created).toBe(1);
    expect(onlyFirst.project.cuts).toHaveLength(1);
  });

  it('sin transcripción los cortes por texto devuelven 404', () => {
    const project = service.create({ videoId: VIDEO_ID });
    expect(statusOf(() => service.addCutFromText(project.id, { startIndex: 0, endIndex: 0 }))).toBe(404);
    expect(statusOf(() => service.removeFillers(project.id, {}))).toBe(404);
  });

  it('la transcripción no se puede pausar', async () => {
    const runner = new JobRunner({
      repo: jobsRepo,
      hub,
      logger,
      handlers: {
        transcribe: () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      },
      planStart: () => ({ ok: true, decision: null }),
      tryAcquire: () => null,
      maxConcurrent: () => 2,
      pausable: (job: Job) => job.type !== 'transcribe',
    });
    let release: (() => void) | null = null;
    jobsRepo.insert({
      id: 'job-pause',
      type: 'transcribe' as JobType,
      videoId: VIDEO_ID,
      payloadJson: null,
    });
    runner.start();
    runner.notifyNewJob();
    await waitFor(() => jobsRepo.byId('job-pause')?.status === 'running');

    let status = 200;
    try {
      runner.pause('job-pause');
    } catch (error) {
      status = error instanceof HttpError ? error.statusCode : 500;
    }
    expect(status).toBe(409);
    expect(jobsRepo.byId('job-pause')?.status).toBe('running');

    runner.cancel('job-pause');
    release?.();
    runner.shutdown();
  });
});

describe('WhisperClient NDJSON', () => {
  let server: Server | null = null;

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server?.close(resolve));
      server = null;
    }
  });

  const listen = async (
    handler: (res: import('node:http').ServerResponse) => void,
  ): Promise<string> => {
    server = createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/transcribe') {
        res.writeHead(404).end();
        return;
      }
      req.resume();
      handler(res);
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  };

  const makeClient = (baseUrl: string, timeoutMs = 5000): WhisperClient =>
    new WhisperClient({ baseUrl, timeoutMs, logger });

  it('lee progreso y resultado línea a línea', async () => {
    const baseUrl = await listen((res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const lines = [
        { type: 'progress', progress: 10, stage: 'tramo 1' },
        { type: 'progress', progress: 80, stage: 'tramo 2' },
        { type: 'result', language: 'es', model: 'small', durationMs: 2000, words },
      ];
      res.write(lines.slice(0, 2).map((line) => `${JSON.stringify(line)}\n`).join(''));
      setTimeout(() => res.end(`${JSON.stringify(lines[2])}\n`), 10);
    });
    const progress: string[] = [];
    const result = await makeClient(baseUrl).transcribe({
      path: 'uploads/video-1/original.mp4',
      signal: new AbortController().signal,
      onProgress: (percent, stage) => progress.push(`${percent}:${stage}`),
    });
    expect(progress).toEqual(['10:tramo 1', '80:tramo 2']);
    expect(result.words).toHaveLength(4);
    expect(result.durationMs).toBe(2000);
  });

  it('falla con línea inválida, evento de error y respuesta no ok', async () => {
    const invalid = await listen((res) => {
      res.writeHead(200);
      res.end('no es json\n');
    });
    await expect(
      makeClient(invalid).transcribe({
        path: 'uploads/x/original.mp4',
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow('NDJSON inválida');

    const failed = await listen((res) => {
      res.writeHead(200);
      res.end(`${JSON.stringify({ type: 'error', error: 'modelo caído' })}\n`);
    });
    await expect(
      makeClient(failed).transcribe({
        path: 'uploads/x/original.mp4',
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow('modelo caído');

    const notOk = await listen((res) => {
      res.writeHead(500);
      res.end();
    });
    await expect(
      makeClient(notOk).transcribe({
        path: 'uploads/x/original.mp4',
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow('respondió 500');
  });

  it('el aborto del job cancela la petición', async () => {
    const baseUrl = await listen((res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ type: 'progress', progress: 5 })}\n`);
      // no cierra: simula un modelo largo
    });
    const controller = new AbortController();
    const pending = makeClient(baseUrl).transcribe({
      path: 'uploads/x/original.mp4',
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    await expect(pending).rejects.toThrow('Transcripción cancelada.');
  });

  it('aplica el timeout configurable', async () => {
    const baseUrl = await listen((res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ type: 'progress', progress: 5 })}\n`);
    });
    await expect(
      makeClient(baseUrl, 120).transcribe({
        path: 'uploads/x/original.mp4',
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow('tiempo máximo');
  });
});