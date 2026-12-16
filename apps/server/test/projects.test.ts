import { beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import { openDatabase, type Db } from '../src/db/client.js';
import { createCutsRepo, type CutsRepo } from '../src/db/edl-cuts.js';
import { createProjectsRepo, type ProjectsRepo } from '../src/db/projects.js';
import { createMediaRepo } from '../src/db/media.js';
import { createOverlaysRepo } from '../src/db/overlays.js';
import { createSilencesRepo, type SilencesRepo } from '../src/db/silences.js';
import { createTranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo, type VersionsRepo } from '../src/db/versions.js';
import { createVideosRepo, type VideosRepo } from '../src/db/videos.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import { ProjectService } from '../src/services/projects.js';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const VIDEO_ID = 'video-1';

interface Fixture {
  db: Db;
  service: ProjectService;
  projects: ProjectsRepo;
  cuts: CutsRepo;
  versions: VersionsRepo;
  silences: SilencesRepo;
  videos: VideosRepo;
}

const setup = (durationMs = 10_000): Fixture => {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const videos = createVideosRepo(db);
  videos.insert({
    id: VIDEO_ID,
    originalPath: 'uploads/video-1/original.mp4',
    originalName: 'Toma uno.mp4',
    sha256: 'a'.repeat(64),
    sizeBytes: 1024,
    durationMs,
    width: 1080,
    height: 1920,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    rotation: 0,
    probeJson: null,
    status: 'ready',
  });

  const projects = createProjectsRepo(db);
  const cuts = createCutsRepo(db);
  const versions = createVersionsRepo(db);
  const silences = createSilencesRepo(db);

  const service = new ProjectService({
    db,
    projects,
    cuts,
    versions,
    silences,
    transcripts: createTranscriptsRepo(db),
    overlays: createOverlaysRepo(db),
    media: createMediaRepo(db),
    videos,
    logger,
  });

  return { db, service, projects, cuts, versions, silences, videos };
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

describe('ProjectService', () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = setup();
  });

  it('crea un proyecto por vídeo con snapshot inicial', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    expect(project.name).toBe('Toma uno');
    expect(project.video.durationMs).toBe(10_000);
    expect(project.timeline.outputDurationMs).toBe(10_000);
    expect(fixture.versions.list(project.id)).toHaveLength(1);
    expect(statusOf(() => fixture.service.create({ videoId: VIDEO_ID }))).toBe(409);
  });

  it('los cortes se reflejan en la duración de salida', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    const updated = fixture.service.addCut(project.id, { sourceInMs: 2000, sourceOutMs: 4000 });
    expect(updated.timeline.outputDurationMs).toBe(8000);
    expect(updated.timeline.segments).toHaveLength(2);
  });

  it('rechaza cortes invertidos, demasiado cortos o fuera del vídeo', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    expect(
      statusOf(() => fixture.service.addCut(project.id, { sourceInMs: 4000, sourceOutMs: 3000 })),
    ).toBe(400);
    expect(
      statusOf(() => fixture.service.addCut(project.id, { sourceInMs: 1000, sourceOutMs: 1050 })),
    ).toBe(400);
    expect(
      statusOf(() =>
        fixture.service.addCut(project.id, { sourceInMs: 9000, sourceOutMs: 11_000 }),
      ),
    ).toBe(400);
  });

  it('cada mutación deja una versión enlazada con la anterior', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    fixture.service.addCut(project.id, { sourceInMs: 1000, sourceOutMs: 2000 });
    const versions = fixture.service.versions(project.id);
    expect(versions).toHaveLength(2);
    expect(versions[0]).toBeDefined();
    const latest = versions[0];
    const oldest = versions[1];
    expect(latest?.parentId).toBe(oldest?.id ?? null);
    expect(latest?.cutCount).toBe(1);
  });

  it('restaurar añade una versión nueva con el snapshot elegido', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    const withCut = fixture.service.addCut(project.id, { sourceInMs: 1000, sourceOutMs: 2000 });
    const oldest = fixture.service.versions(project.id).at(-1);
    expect(oldest).toBeDefined();

    fixture.service.deleteCut(project.id, withCut.cuts[0]?.id ?? '');
    const restored = fixture.service.restore(project.id, oldest?.id ?? '');
    expect(restored.cuts).toHaveLength(0);
    expect(fixture.service.versions(project.id)).toHaveLength(4);
  });

  it('aplicar una detección crea cortes y no se puede repetir', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    const detection = fixture.silences.insert({
      id: 'detection-1',
      projectId: project.id,
      jobId: null,
      preset: 'normal',
      params: { noiseDb: -35, minDurationMs: 450, paddingMs: 100, gainDb: 0 },
      ranges: [
        { startMs: 2000, endMs: 3000 },
        { startMs: 6000, endMs: 6800 },
      ],
      meanVolumeDb: -22.5,
    });

    const applied = fixture.service.applySilence(project.id, detection.id);
    expect(applied.cuts).toHaveLength(2);
    expect(applied.cuts.every((cut) => cut.reason === 'silence')).toBe(true);
    expect(applied.timeline.outputDurationMs).toBe(8200);
    expect(statusOf(() => fixture.service.applySilence(project.id, detection.id))).toBe(409);
  });

  it('aplicar solo los rangos elegidos', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    const detection = fixture.silences.insert({
      id: 'detection-2',
      projectId: project.id,
      jobId: null,
      preset: 'soft',
      params: { noiseDb: -40, minDurationMs: 700, paddingMs: 150, gainDb: 0 },
      ranges: [
        { startMs: 1000, endMs: 2500 },
        { startMs: 5000, endMs: 6200 },
      ],
      meanVolumeDb: null,
    });

    const applied = fixture.service.applySilence(project.id, detection.id, [1]);
    expect(applied.cuts).toHaveLength(1);
    expect(applied.cuts[0]?.sourceInMs).toBe(5000);
  });

  it('la lista resume cortes y duración sin cargar el detalle', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    fixture.service.addCut(project.id, { sourceInMs: 1000, sourceOutMs: 2000 });
    const [summary] = fixture.service.list();
    expect(summary).toMatchObject({
      id: project.id,
      cutCount: 1,
      activeCutCount: 1,
      outputDurationMs: 9000,
      sourceDurationMs: 10_000,
    });
  });

  it('borrar el proyecto no toca el vídeo', () => {
    const project = fixture.service.create({ videoId: VIDEO_ID });
    fixture.service.remove(project.id);
    expect(fixture.projects.byId(project.id)).toBeNull();
    expect(fixture.videos.byId(VIDEO_ID)).not.toBeNull();
    expect(statusOf(() => fixture.service.detail(project.id))).toBe(404);
  });
});