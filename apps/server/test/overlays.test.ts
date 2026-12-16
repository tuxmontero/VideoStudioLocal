import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import { testConfig } from '../src/config.js';
import { openDatabase, type Db } from '../src/db/client.js';
import { createCutsRepo, type CutsRepo } from '../src/db/edl-cuts.js';
import { createJobsRepo } from '../src/db/jobs.js';
import { createMediaRepo, type MediaRepo } from '../src/db/media.js';
import { createOverlaysRepo, type OverlaysRepo } from '../src/db/overlays.js';
import { createProjectsRepo, type ProjectsRepo } from '../src/db/projects.js';
import { createSilencesRepo } from '../src/db/silences.js';
import { createTranscriptsRepo, type TranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo, type VersionsRepo } from '../src/db/versions.js';
import { createVideosRepo } from '../src/db/videos.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import type { MediaProbeFn } from '../src/media/ffprobe.js';
import type { FfmpegRunner } from '../src/services/ffmpeg-runner.js';
import { MediaService } from '../src/services/media.js';
import { ProjectService } from '../src/services/projects.js';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const VIDEO_ID = 'video-1';

const statusOf = (fn: () => unknown): number => {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error.statusCode;
    throw error;
  }
  return 200;
};

const makeFfmpeg = (): FfmpegRunner => {
  return {
    run: async (options: { args: string[] }) => {
      const last = options.args[options.args.length - 1] ?? '';
      writeFileSync(last, 'thumb');
      return { code: 0, aborted: false, stderr: '' };
    },
  } as unknown as FfmpegRunner;
};

const makeProbe = (overrides: Partial<{ width: number; height: number; durationMs: number | null; videoCodec: string | null }> = {}): MediaProbeFn =>
  (async () => ({
    durationMs: overrides.durationMs === undefined ? null : overrides.durationMs,
    width: overrides.width ?? 1080,
    height: overrides.height ?? 1920,
    fps: overrides.videoCodec ? 30 : null,
    videoCodec: overrides.videoCodec === undefined ? 'png' : overrides.videoCodec,
    audioCodec: null,
    rotation: 0,
    raw: '{}',
  })) as MediaProbeFn;

interface Fixture {
  db: Db;
  dataDir: string;
  projects: ProjectsRepo;
  cuts: CutsRepo;
  versions: VersionsRepo;
  overlays: OverlaysRepo;
  media: MediaRepo;
  transcripts: TranscriptsRepo;
  service: ProjectService;
  projectId: string;
}

const setup = (): Fixture => {
  const dataDir = mkdtempSync(join(tmpdir(), 'vs-overlays-'));
  const config = testConfig({ DATA_DIR: dataDir });
  const db = openDatabase(':memory:');
  runMigrations(db);
  const videos = createVideosRepo(db);
  videos.insert({
    id: VIDEO_ID,
    originalPath: 'uploads/video-1/original.mp4',
    originalName: 'Toma.mp4',
    sha256: 'a'.repeat(64),
    sizeBytes: 1024,
    durationMs: 10000,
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
  const overlays = createOverlaysRepo(db);
  const media = createMediaRepo(db);
  const transcripts = createTranscriptsRepo(db);
  const service = new ProjectService({
    db,
    projects,
    cuts,
    versions,
    silences: createSilencesRepo(db),
    transcripts,
    overlays,
    media,
    videos,
    logger,
  });
  const project = service.create({ videoId: VIDEO_ID, name: 'Overlays' });
  return {
    db,
    dataDir,
    projects,
    cuts,
    versions,
    overlays,
    media,
    transcripts,
    service,
    projectId: project.id,
  };
};

const insertMedia = (fixture: Fixture, id = 'media-1', kind: 'image' | 'video' = 'image') => {
  return fixture.media.insert({
    id,
    kind,
    originalName: kind === 'image' ? 'logo.png' : 'clip.mp4',
    path: `media/library/${id}/asset.${kind === 'image' ? 'png' : 'mp4'}`,
    thumbPath: `media/library/${id}/thumb.jpg`,
    mime: kind === 'image' ? 'image/png' : 'video/mp4',
    width: 1080,
    height: 1920,
    durationMs: kind === 'video' ? 2000 : null,
    sizeBytes: 512,
    sha256: (kind === 'image' ? 'b' : 'c').repeat(64),
  });
};

describe('ProjectService: overlays y anotaciones', () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = setup();
    insertMedia(fixture, 'media-1', 'image');
    insertMedia(fixture, 'media-video', 'video');
  });

  afterEach(() => {
    fixture.db.close();
    rmSync(fixture.dataDir, { recursive: true, force: true });
  });

  it('crea anotación por tiempo y overlay por palabras, y versiona ambos', () => {
    const withAnnotation = fixture.service.createOverlay(fixture.projectId, {
      kind: 'annotation',
      label: 'Flecha',
      anchor: { anchorKind: 'time', sourceStartMs: 1000, sourceEndMs: 3000 },
      config: {
        shape: 'arrow',
        geometry: { x1: 0.2, y1: 0.3, x2: 0.5, y2: 0.2 },
        color: '#f97316',
        strokeWidth: 10,
        fillOpacity: 0.2,
        animation: 'fade',
        animationMs: 250,
        zIndex: 30,
      },
    });
    expect(withAnnotation.overlays).toHaveLength(1);
    expect(withAnnotation.overlays[0]).toMatchObject({
      kind: 'annotation',
      mediaId: null,
      anchorKind: 'time',
      orphaned: false,
      outputWindow: { startMs: 1000, endMs: 3000 },
    });

    fixture.transcripts.replace({
      id: 'tr-1',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10000,
      words: [
        { word: 'hola', startMs: 500, endMs: 900, probability: 0.9, isFiller: false },
        { word: 'mundo', startMs: 1000, endMs: 1500, probability: 0.9, isFiller: false },
      ],
    });
    const withMedia = fixture.service.createOverlay(fixture.projectId, {
      kind: 'image',
      mediaId: 'media-1',
      label: 'Logo',
      anchor: { anchorKind: 'words', wordStartIdx: 0, wordEndIdx: 1 },
      config: {
        layout: 'pip',
        rect: null,
        corner: 'tr',
        opacity: 1,
        animation: 'fade',
        animationMs: 300,
        loop: false,
        zIndex: 10,
      },
    });
    const mediaOverlay = withMedia.overlays.find((item) => item.kind === 'image');
    expect(mediaOverlay).toMatchObject({
      anchorKind: 'words',
      wordStartIdx: 0,
      wordEndIdx: 1,
      sourceStartMs: 500,
      sourceEndMs: 1500,
      outputWindow: { startMs: 500, endMs: 1500 },
      orphaned: false,
    });
    expect(mediaOverlay?.media?.originalName).toBe('logo.png');

    const versions = fixture.service.versions(fixture.projectId);
    expect(versions[0]).toMatchObject({ cutCount: 0, overlayCount: 2 });
    expect(versions.some((version) => version.label === 'overlay: image')).toBe(true);
    expect(versions.some((version) => version.label === 'overlay: annotation')).toBe(true);
  });

  it('rechaza medios inexistentes o de tipo distinto, y anclas fuera de rango', () => {
    const config = {
      layout: 'free',
      rect: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
      corner: null,
      opacity: 1,
      animation: 'none',
      animationMs: 0,
      loop: false,
      zIndex: 10,
    } as const;
    expect(
      statusOf(() =>
        fixture.service.createOverlay(fixture.projectId, {
          kind: 'image',
          mediaId: 'no-existe',
          anchor: { anchorKind: 'time', sourceStartMs: 0, sourceEndMs: 1000 },
          config,
        }),
      ),
    ).toBe(404);
    expect(
      statusOf(() =>
        fixture.service.createOverlay(fixture.projectId, {
          kind: 'image',
          mediaId: 'media-video',
          anchor: { anchorKind: 'time', sourceStartMs: 0, sourceEndMs: 1000 },
          config,
        }),
      ),
    ).toBe(400);
    expect(
      statusOf(() =>
        fixture.service.createOverlay(fixture.projectId, {
          kind: 'image',
          mediaId: 'media-1',
          anchor: { anchorKind: 'time', sourceStartMs: 0, sourceEndMs: 20000 },
          config,
        }),
      ),
    ).toBe(400);
    expect(
      statusOf(() =>
        fixture.service.createOverlay(fixture.projectId, {
          kind: 'image',
          mediaId: 'media-1',
          anchor: { anchorKind: 'words', wordStartIdx: 0, wordEndIdx: 0 },
          config,
        }),
      ),
    ).toBe(422);
  });

  it('marca huérfano al cubrir su ventana y lo limpia al desactivar el corte', () => {
    const project = fixture.service.createOverlay(fixture.projectId, {
      kind: 'annotation',
      anchor: { anchorKind: 'time', sourceStartMs: 1000, sourceEndMs: 3000 },
      config: {
        shape: 'circle',
        geometry: { x1: 0.2, y1: 0.2, x2: 0.5, y2: 0.5 },
        color: '#22c55e',
        strokeWidth: 8,
        fillOpacity: 0.1,
        animation: 'none',
        animationMs: 0,
        zIndex: 20,
      },
    });
    const overlayId = project.overlays[0]?.id ?? '';
    const withCut = fixture.service.addCut(fixture.projectId, {
      sourceInMs: 1000,
      sourceOutMs: 3500,
    });
    expect(withCut.overlays[0]).toMatchObject({
      orphaned: true,
      orphanReason: 'anchor_cut',
      outputWindow: null,
    });
    // La fila sigue existiendo, no se borra.
    expect(fixture.overlays.byId(overlayId)?.orphaned).toBe(true);

    const cutId = withCut.cuts[0]?.id ?? '';
    const disabled = fixture.service.updateCut(fixture.projectId, cutId, { enabled: false });
    expect(disabled.overlays[0]).toMatchObject({
      orphaned: false,
      orphanReason: null,
      outputWindow: { startMs: 1000, endMs: 3000 },
    });

    fixture.service.deleteOverlay(fixture.projectId, overlayId);
    fixture.service.restore(fixture.projectId, fixture.service.versions(fixture.projectId).at(-1)?.id ?? '');
    // El snapshot más antiguo (creación) no tiene overlays.
    expect(fixture.service.detail(fixture.projectId).overlays).toHaveLength(0);
  });

  it('un overlay parcialmente cortado conserva la ventana visible', () => {
    const project = fixture.service.createOverlay(fixture.projectId, {
      kind: 'image',
      mediaId: 'media-1',
      anchor: { anchorKind: 'time', sourceStartMs: 500, sourceEndMs: 1500 },
      config: {
        layout: 'pip',
        rect: null,
        corner: 'tr',
        opacity: 1,
        animation: 'fade',
        animationMs: 300,
        loop: false,
        zIndex: 10,
      },
    });
    expect(project.overlays[0]?.orphaned).toBe(false);
    const cut = fixture.service.addCut(fixture.projectId, { sourceInMs: 1000, sourceOutMs: 3500 });
    expect(cut.overlays[0]).toMatchObject({
      orphaned: false,
      outputWindow: { startMs: 500, endMs: 1000 },
    });
  });

  it('re-transcribir no rompe el ancla de palabras: usa el rango guardado', () => {
    fixture.transcripts.replace({
      id: 'tr-1',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10000,
      words: [
        { word: 'hola', startMs: 500, endMs: 900, probability: 0.9, isFiller: false },
        { word: 'mundo', startMs: 1000, endMs: 1500, probability: 0.9, isFiller: false },
      ],
    });
    fixture.service.createOverlay(fixture.projectId, {
      kind: 'image',
      mediaId: 'media-1',
      anchor: { anchorKind: 'words', wordStartIdx: 0, wordEndIdx: 1 },
      config: {
        layout: 'fullscreen',
        rect: null,
        corner: null,
        opacity: 1,
        animation: 'none',
        animationMs: 0,
        loop: false,
        zIndex: 10,
      },
    });
    fixture.transcripts.replace({
      id: 'tr-2',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10000,
      words: [
        { word: 'otra', startMs: 6000, endMs: 6400, probability: 0.9, isFiller: false },
        { word: 'cosa', startMs: 6500, endMs: 7000, probability: 0.9, isFiller: false },
      ],
    });
    fixture.service.refreshOverlaysForVideo(VIDEO_ID);
    const overlay = fixture.service.detail(fixture.projectId).overlays[0];
    expect(overlay).toMatchObject({
      orphaned: false,
      sourceStartMs: 500,
      sourceEndMs: 1500,
      outputWindow: { startMs: 500, endMs: 1500 },
    });
  });

  it('restaurar una versión restaura cortes y overlays juntos; snapshots legados siguen valiendo', () => {
    const created = fixture.service.createOverlay(fixture.projectId, {
      kind: 'image',
      mediaId: 'media-1',
      anchor: { anchorKind: 'time', sourceStartMs: 0, sourceEndMs: 1000 },
      config: {
        layout: 'fullscreen',
        rect: null,
        corner: null,
        opacity: 1,
        animation: 'none',
        animationMs: 0,
        loop: false,
        zIndex: 10,
      },
    });
    const overlayId = created.overlays[0]?.id ?? '';
    const afterCut = fixture.service.addCut(fixture.projectId, { sourceInMs: 8000, sourceOutMs: 9000 });
    const targetVersion = fixture.service
      .versions(fixture.projectId)
      .find((version) => version.label === 'corte manual');
    expect(targetVersion).toBeDefined();
    fixture.service.deleteOverlay(fixture.projectId, overlayId);
    const restored = fixture.service.restore(fixture.projectId, targetVersion?.id ?? '');
    expect(restored.overlays).toHaveLength(1);
    expect(restored.cuts).toHaveLength(1);
    expect(restored.overlays[0]?.id).toBe(overlayId);
    expect(restored.overlays[0]?.orphaned).toBe(false);
    void afterCut;

    // Snapshot legado (array de cortes) sin overlays.
    const legacy = fixture.versions.insert({
      id: 'legacy-version',
      projectId: fixture.projectId,
      parentId: null,
      snapshotJson: JSON.stringify([
        {
          id: 'legacy-cut',
          sourceInMs: 1000,
          sourceOutMs: 2000,
          enabled: true,
          reason: 'manual',
          payload: null,
        },
      ]),
      label: 'legado',
    });
    const legacyRestored = fixture.service.restore(fixture.projectId, legacy.id);
    expect(legacyRestored.overlays).toHaveLength(0);
    expect(legacyRestored.cuts).toHaveLength(1);
    expect(legacyRestored.cuts[0]?.sourceInMs).toBe(1000);
  });
});

describe('MediaService: biblioteca de medios', () => {
  let dataDir: string;
  let db: Db;
  let overlays: OverlaysRepo;
  let mediaRepo: MediaRepo;
  let media: MediaService;
  let probe: MediaProbeFn;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'vs-media-'));
    db = openDatabase(':memory:');
    runMigrations(db);
    overlays = createOverlaysRepo(db);
    mediaRepo = createMediaRepo(db);
    probe = makeProbe();
    media = new MediaService({
      config: testConfig({ DATA_DIR: dataDir }),
      repo: mediaRepo,
      overlays,
      ffmpeg: makeFfmpeg(),
      probe: (file) => probe(file),
      logger,
    });
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const upload = async (name: string, content = 'imagen') =>
    media.ingest({
      originalName: name,
      stream: Readable.from([Buffer.from(content)]),
    });

  it('ingiere una imagen, genera miniatura y deduplica por SHA-256', async () => {
    const asset = await upload('logo.png');
    expect(asset).toMatchObject({
      kind: 'image',
      originalName: 'logo.png',
      width: 1080,
      height: 1920,
      durationMs: null,
      mime: 'image/png',
    });
    expect(existsSync(join(dataDir, asset.path))).toBe(true);
    expect(existsSync(join(dataDir, asset.thumbPath))).toBe(true);
    expect(media.list({ page: 1, pageSize: 10 }).total).toBe(1);

    await expect(upload('copia.png')).rejects.toMatchObject({
      statusCode: 409,
      details: { mediaId: asset.id },
    });
    await expect(upload('nota.txt')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('valida vídeos con duración y rechaza medios sin dimensiones', async () => {
    probe = makeProbe({ durationMs: 2500, videoCodec: 'h264' });
    const video = await upload('clip.mp4', 'video');
    expect(video).toMatchObject({ kind: 'video', durationMs: 2500 });

    probe = makeProbe({ width: 0 as unknown as number });
    await expect(upload('raro.png', 'otra')).rejects.toMatchObject({ statusCode: 422 });
  });

  it('no borra un medio usado por un overlay; al quitarlo borra los ficheros', async () => {
    const asset = await upload('logo.png');
    const videos = createVideosRepo(db);
    videos.insert({
      id: VIDEO_ID,
      originalPath: 'uploads/video-1/original.mp4',
      originalName: 'Toma.mp4',
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      durationMs: 10000,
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
    const service = new ProjectService({
      db,
      projects,
      cuts: createCutsRepo(db),
      versions: createVersionsRepo(db),
      silences: createSilencesRepo(db),
      transcripts: createTranscriptsRepo(db),
      overlays,
      media: mediaRepo,
      videos,
      logger,
    });
    const project = service.create({ videoId: VIDEO_ID });
    const withOverlay = service.createOverlay(project.id, {
      kind: 'image',
      mediaId: asset.id,
      anchor: { anchorKind: 'time', sourceStartMs: 0, sourceEndMs: 1000 },
      config: {
        layout: 'pip',
        rect: null,
        corner: 'tr',
        opacity: 1,
        animation: 'fade',
        animationMs: 300,
        loop: false,
        zIndex: 10,
      },
    });
    await expect(media.remove(asset.id)).rejects.toMatchObject({ statusCode: 409 });
    service.deleteOverlay(project.id, withOverlay.overlays[0]?.id ?? '');
    await media.remove(asset.id);
    expect(mediaRepo.byId(asset.id)).toBeNull();
    expect(existsSync(join(dataDir, 'media', 'library', asset.id))).toBe(false);
  });
});
