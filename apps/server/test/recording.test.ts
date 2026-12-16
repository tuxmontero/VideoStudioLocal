import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import { testConfig } from '../src/config.js';
import { openDatabase, type Db } from '../src/db/client.js';
import { createCutsRepo } from '../src/db/edl-cuts.js';
import { createMarkersRepo, type MarkersRepo } from '../src/db/markers.js';
import { createMediaRepo } from '../src/db/media.js';
import { createOverlaysRepo } from '../src/db/overlays.js';
import { createProjectsRepo } from '../src/db/projects.js';
import { createScriptsRepo } from '../src/db/scripts.js';
import { createSilencesRepo } from '../src/db/silences.js';
import { createTranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo } from '../src/db/versions.js';
import { createVideosRepo, type VideosRepo } from '../src/db/videos.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import type { MediaProbeFn } from '../src/media/ffprobe.js';
import { MarkersService } from '../src/services/markers.js';
import { ProjectService } from '../src/services/projects.js';
import { RecordingsService } from '../src/services/recordings.js';
import { ScriptsService } from '../src/services/scripts.js';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const statusOf = (fn: () => unknown): number => {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error.statusCode;
    throw error;
  }
  return 200;
};

const waitStatus = async (fn: () => Promise<unknown>, expected: number): Promise<void> => {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(expected);
    return;
  }
  throw new Error(`Se esperaba HTTP ${expected}`);
};

const probe: MediaProbeFn = (async () => ({
  durationMs: 8000,
  width: 1080,
  height: 1920,
  fps: 30,
  videoCodec: 'vp9',
  audioCodec: 'opus',
  rotation: 0,
  raw: '{}',
})) as MediaProbeFn;

describe('RecordingsService', () => {
  let dataDir: string;
  let db: Db;
  let videos: VideosRepo;
  let markers: MarkersRepo;
  let service: RecordingsService;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'vs-recordings-'));
    db = openDatabase(':memory:');
    runMigrations(db);
    videos = createVideosRepo(db);
    markers = createMarkersRepo(db);
    service = new RecordingsService({
      config: testConfig({ DATA_DIR: dataDir, MAX_UPLOAD_MB: 1 }),
      db,
      videos,
      markers,
      probe,
      ffmpeg: {
        run: async () => ({ code: 0, aborted: false, stderr: '' }),
      } as never,
      logger,
      chunkBytesMax: 16,
    });
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const chunk = (text: string) =>
    service.appendChunk(
      // se pasa el id en cada test; helper con placeholder para claridad
      '' as never,
      Readable.from([Buffer.from(text)]),
    );

  it('crea sesión, concatena chunks en orden y finaliza como vídeo original 0444', async () => {
    const session = await service.createSession();
    expect(session.maxBytes).toBe(1024 * 1024);
    expect(session.chunkBytesMax).toBe(16);
    const r1 = await service.appendChunk(session.id, Readable.from([Buffer.from('hola ')]));
    expect(r1).toMatchObject({ received: 5, totalBytes: 5 });
    const r2 = await service.appendChunk(session.id, Readable.from([Buffer.from('mundo')]));
    expect(r2.totalBytes).toBe(10);
    const partPath = join(dataDir, 'temp', 'recordings', `${session.id}.part`);
    expect(readFileSync(partPath, 'utf8')).toBe('hola mundo');

    const finished = await service.finish(session.id, {
      originalName: 'toma.webm',
      markers: [
        { kind: 'retake', timeMs: 1000, endMs: 3000, note: null },
        { kind: 'note', timeMs: 9500, note: '  revisar  ' },
      ],
      createProject: true,
    });
    expect(finished.video).toMatchObject({
      originalName: 'toma.webm',
      width: 1080,
      height: 1920,
      durationMs: 8000,
      videoCodec: 'vp9',
      audioCodec: 'opus',
    });
    const videoPath = join(dataDir, 'uploads', finished.video.id, 'original.webm');
    expect(existsSync(videoPath)).toBe(true);
    expect(statSync(videoPath).mode & 0o777).toBe(0o444);
    expect(readFileSync(videoPath, 'utf8')).toBe('hola mundo');
    expect(videos.byId(finished.video.id)).not.toBeNull();
    expect(finished.markers).toHaveLength(2);
    expect(finished.markers[1]).toMatchObject({ kind: 'note', timeMs: 8000, note: 'revisar' });
    expect(existsSync(partPath)).toBe(false);
    await waitStatus(() => service.cancel(session.id), 404);
  });

  it('rechaza chunk demasiado grande sin corromper la sesión y permite reintentar', async () => {
    const session = await service.createSession();
    await waitStatus(
      () => service.appendChunk(session.id, Readable.from([Buffer.from('x'.repeat(20))])),
      413,
    );
    const ok = await service.appendChunk(session.id, Readable.from([Buffer.from('ok')]));
    expect(ok.totalBytes).toBe(2);
    const finished = await service.finish(session.id, { markers: [] });
    expect(finished.video.originalName).toMatch(/^grabacion-.*\.webm$/);
  });

  it('valida extensión, vídeo inválido, duplicado y sesiones desconocidas', async () => {
    expect(statusOf(() => service.createSession())).toBe(200);
    await waitStatus(() => service.appendChunk('no-existe', Readable.from([Buffer.from('x')])), 404);
    await waitStatus(() => service.finish('no-existe', { markers: [] }), 404);
    await waitStatus(() => service.cancel('no-existe'), 404);

    const badExt = await service.createSession();
    await service.appendChunk(badExt.id, Readable.from([Buffer.from('datos')]));
    await waitStatus(
      () => service.finish(badExt.id, { originalName: 'nota.txt', markers: [] }),
      400,
    );

    const first = await service.createSession();
    await service.appendChunk(first.id, Readable.from([Buffer.from('mismo-contenido')]));
    await service.finish(first.id, { markers: [] });

    const dup = await service.createSession();
    await service.appendChunk(dup.id, Readable.from([Buffer.from('mismo-contenido')]));
    await waitStatus(() => service.finish(dup.id, { markers: [] }), 409);
  });

  it('cancelar borra el temporal', async () => {
    const session = await service.createSession();
    await service.appendChunk(session.id, Readable.from([Buffer.from('abc')]));
    const partPath = join(dataDir, 'temp', 'recordings', `${session.id}.part`);
    expect(existsSync(partPath)).toBe(true);
    await service.cancel(session.id);
    expect(existsSync(partPath)).toBe(false);
    await waitStatus(() => service.cancel(session.id), 404);
  });

  void chunk;
});

describe('MarkersService y ScriptsService', () => {
  let db: Db;
  let markers: MarkersRepo;
  let markersService: MarkersService;
  let projects: ProjectService;
  let videoId: string;
  let projectId: string;
  let scripts: ScriptsService;

  beforeEach(() => {
    db = openDatabase(':memory:');
    runMigrations(db);
    const videos = createVideosRepo(db);
    videoId = 'video-1';
    videos.insert({
      id: videoId,
      originalPath: 'uploads/video-1/original.webm',
      originalName: 'Toma.webm',
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      durationMs: 10000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'vp9',
      audioCodec: 'opus',
      rotation: 0,
      probeJson: null,
      status: 'ready',
    });
    markers = createMarkersRepo(db);
    projects = new ProjectService({
      db,
      projects: createProjectsRepo(db),
      cuts: createCutsRepo(db),
      versions: createVersionsRepo(db),
      silences: createSilencesRepo(db),
      transcripts: createTranscriptsRepo(db),
      overlays: createOverlaysRepo(db),
      media: createMediaRepo(db),
      videos,
      logger,
    });
    markersService = new MarkersService({ markers, videos, projects });
    projectId = projects.create({ videoId }).id;
    scripts = new ScriptsService(createScriptsRepo(db));
  });

  afterEach(() => {
    db.close();
  });

  it('CRUD de marcadores con validación de tiempos', () => {
    const note = markersService.create(videoId, { kind: 'note', timeMs: 1500, note: '  hola  ' });
    expect(note).toMatchObject({ kind: 'note', timeMs: 1500, endMs: null, note: 'hola' });
    const retake = markersService.create(videoId, { kind: 'retake', timeMs: 1000, endMs: 3000 });
    expect(markersService.listByVideo(videoId).map((marker) => marker.id)).toEqual([
      retake.id,
      note.id,
    ]);
    expect(statusOf(() => markersService.create(videoId, { timeMs: 20000 }))).toBe(400);
    expect(
      statusOf(() => markersService.create(videoId, { kind: 'retake', timeMs: 3000, endMs: 1000 })),
    ).toBe(400);
    const updated = markersService.update(note.id, { note: 'editada', timeMs: 2000 });
    expect(updated).toMatchObject({ note: 'editada', timeMs: 2000 });
    expect(statusOf(() => markersService.update(note.id, { endMs: 100 }))).toBe(400);
    markersService.remove(note.id);
    expect(statusOf(() => markersService.byId(note.id))).toBe(404);
  });

  it('convierte un retake en corte versionado y rechaza marcadores puntuales', () => {
    const retake = markersService.create(videoId, { kind: 'retake', timeMs: 1000, endMs: 3000 });
    const detail = markersService.cutFromMarker(projectId, retake.id, {});
    expect(detail.cuts).toHaveLength(1);
    expect(detail.cuts[0]).toMatchObject({
      sourceInMs: 1000,
      sourceOutMs: 3000,
      reason: 'retake',
      payload: { markerId: retake.id, markerKind: 'retake' },
    });
    expect(detail.timeline.outputDurationMs).toBe(8000);
    const versions = projects.versions(projectId);
    expect(versions[0]?.label).toBe('toma marcada');
    expect(versions[0]?.cutCount).toBe(1);

    const point = markersService.create(videoId, { kind: 'note', timeMs: 5000 });
    expect(statusOf(() => markersService.cutFromMarker(projectId, point.id, {}))).toBe(400);
    const fromPoint = markersService.cutFromMarker(projectId, point.id, {
      sourceInMs: 4500,
      sourceOutMs: 5500,
    });
    expect(fromPoint.cuts).toHaveLength(2);

    // Borrar el marcador no borra el corte
    markersService.remove(retake.id);
    expect(projects.detail(projectId).cuts).toHaveLength(2);
  });

  it('CRUD de guiones', () => {
    const script = scripts.create({ title: 'Gancho', body: 'Hola mundo' });
    expect(scripts.list()).toHaveLength(1);
    const updated = scripts.update(script.id, { title: 'Gancho v2' });
    expect(updated.title).toBe('Gancho v2');
    expect(statusOf(() => scripts.update('no-existe', { title: 'x' }))).toBe(404);
    scripts.remove(script.id);
    expect(scripts.list()).toEqual([]);
    expect(statusOf(() => scripts.remove(script.id))).toBe(404);
  });
});
