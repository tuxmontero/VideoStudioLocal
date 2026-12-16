import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import {
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  DEFAULT_AUTO_EDIT_CONFIG,
  DEFAULT_HOOK_CARD_SETTINGS,
} from '@videostudio/shared';
import { testConfig } from '../src/config.js';
import { openDatabase, type Db } from '../src/db/client.js';
import { createAIProvidersRepo } from '../src/db/ai-providers.js';
import { createAutomationsRepo, type AutomationsRepo } from '../src/db/automations.js';
import { createCutsRepo } from '../src/db/edl-cuts.js';
import { createJobsRepo, type JobsRepo } from '../src/db/jobs.js';
import { createMediaRepo, type MediaRepo } from '../src/db/media.js';
import { createOutputSettingsRepo, type OutputSettingsRepo } from '../src/db/output-settings.js';
import { createOverlaysRepo } from '../src/db/overlays.js';
import { createProjectsRepo, type ProjectsRepo } from '../src/db/projects.js';
import { createSettingsRepo } from '../src/db/settings.js';
import { createSilencesRepo, type SilencesRepo } from '../src/db/silences.js';
import { createTranscriptsRepo, type TranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo } from '../src/db/versions.js';
import { createVideosRepo, type VideosRepo } from '../src/db/videos.js';
import { createWatchImportsRepo } from '../src/db/watch-imports.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import type { MediaProbeFn } from '../src/media/ffprobe.js';
import { buildAudioGraph } from '../src/services/audio-chain.js';
import { AutomationService, createAutoEditHandler } from '../src/services/automation.js';
import type { ExportsService } from '../src/services/exports.js';
import type { FfmpegRunner } from '../src/services/ffmpeg-runner.js';
import { OutputService } from '../src/services/output.js';
import { ProjectService } from '../src/services/projects.js';
import { VideoService } from '../src/services/videos.js';
import { WatchService } from '../src/services/watch.js';


const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const VIDEO_ID = 'video-1';

const makeFfmpeg = (): { runner: FfmpegRunner; calls: string[][] } => {
  const calls: string[][] = [];
  const runner = {
    run: async (options: { args: string[] }) => {
      calls.push(options.args);
      if (options.args.some((arg) => arg.includes('volumedetect'))) {
        return { code: 0, aborted: false, stderr: '[Parsed_volumedetect_0] mean_volume: -22.0 dB' };
      }
      if (options.args.some((arg) => arg.includes('silencedetect'))) {
        return {
          code: 0,
          aborted: false,
          stderr:
            '[silencedetect @ 0x1] silence_start: 2.0\n[silencedetect @ 0x1] silence_end: 4.0 | silence_duration: 2.0\n',
        };
      }
      return { code: 0, aborted: false, stderr: '' };
    },
  } as unknown as FfmpegRunner;
  return { runner, calls };
};

describe('audio-chain con transición fade', () => {
  it('añade afade in/out por segmento acotado a la mitad y no cambia la duración', () => {
    const base = {
      segments: [
        { sourceInMs: 0, sourceOutMs: 2000 },
        { sourceInMs: 4000, sourceOutMs: 8000 },
      ],
      outputDurationMs: 6000,
      hasOriginalAudio: true,
      denoise: false,
      eqCompressor: false,
      music: null,
      normalize: false,
    };
    const plain = buildAudioGraph(base);
    const faded = buildAudioGraph({ ...base, transition: { type: 'fade', durationMs: 400 } });
    expect(plain.filterComplex).not.toContain('afade');
    expect(faded.filterComplex).toContain('afade=t=in:st=0:d=0.400');
    expect(faded.filterComplex).toContain('afade=t=out:st=1.600:d=0.400');
    const short = buildAudioGraph({
      segments: [{ sourceInMs: 0, sourceOutMs: 500 }],
      outputDurationMs: 500,
      hasOriginalAudio: true,
      denoise: false,
      eqCompressor: false,
      music: null,
      normalize: false,
      transition: { type: 'fade', durationMs: 1000 },
    });
    // En un segmento de 0.5 s el fade se limita a 0.25 s
    expect(short.filterComplex).toContain('afade=t=in:st=0:d=0.250');
    expect(short.filterComplex).toContain('afade=t=out:st=0.250:d=0.250');
  });
});

interface AutoFixture {
  db: Db;
  dataDir: string;
  projects: ProjectsRepo;
  videos: VideosRepo;
  transcripts: TranscriptsRepo;
  silences: SilencesRepo;
  outputsRepo: OutputSettingsRepo;
  outputs: OutputService;
  media: MediaRepo;
  automations: AutomationsRepo;
  jobsRepo: JobsRepo;
  projectService: ProjectService;
  service: AutomationService;
  projectId: string;
}

const setupAuto = (transcript: boolean): AutoFixture => {
  const dataDir = mkdtempSync(join(tmpdir(), 'vs-auto-'));
  const config = testConfig({ DATA_DIR: dataDir });
  const db = openDatabase(':memory:');
  runMigrations(db);
  const projects = createProjectsRepo(db);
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
  mkdirSync(join(dataDir, 'uploads', VIDEO_ID), { recursive: true });
  writeFileSync(join(dataDir, 'uploads', VIDEO_ID, 'original.mp4'), 'original');
  const transcripts = createTranscriptsRepo(db);
  const silences = createSilencesRepo(db);
  const outputsRepo = createOutputSettingsRepo(db);
  const media = createMediaRepo(db);
  const automations = createAutomationsRepo(db);
  const jobsRepo = createJobsRepo(db);
  const projectService = new ProjectService({
    db,
    projects,
    cuts: createCutsRepo(db),
    versions: createVersionsRepo(db),
    silences,
    transcripts,
    overlays: createOverlaysRepo(db),
    media,
    videos,
    logger,
  });
  const outputs = new OutputService({ config, outputs: outputsRepo, projects, media, logger });
  const service = new AutomationService({
    projects,
    videos,
    transcripts,
    automations,
    outputs,
    jobsRepo,
    logger,
  });
  const projectId = projectService.create({ videoId: VIDEO_ID }).id;
  if (transcript) {
    transcripts.replace({
      id: 'tr-1',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 10000,
      words: [
        { word: 'Hola', startMs: 0, endMs: 400, probability: 0.9, isFiller: false },
        { word: 'eh', startMs: 500, endMs: 700, probability: 0.9, isFiller: true },
        { word: 'mundo', startMs: 8000, endMs: 8500, probability: 0.9, isFiller: false },
      ],
    });
  }
  return {
    db,
    dataDir,
    projects,
    videos,
    transcripts,
    silences,
    outputsRepo,
    outputs,
    media,
    automations,
    jobsRepo,
    projectService,
    service,
    projectId,
  };
};

describe('OutputService avanzado y autoedición', () => {
  let fixture: AutoFixture;
  let ffmpeg: ReturnType<typeof makeFfmpeg>;

  beforeEach(() => {
    fixture = setupAuto(true);
    ffmpeg = makeFfmpeg();
  });

  afterEach(() => {
    fixture.db.close();
    rmSync(fixture.dataDir, { recursive: true, force: true });
  });

  it('valida la marca de agua y projectsUsingWatermark detecta el uso', () => {
    expect(fixture.outputs.get(fixture.projectId).advanced).toEqual(DEFAULT_ADVANCED_OUTPUT_SETTINGS);
    const missing = {
      ...DEFAULT_ADVANCED_OUTPUT_SETTINGS,
      watermark: { mediaId: 'no-existe', corner: 'tr' as const, widthRatio: 0.2, opacity: 1, marginPx: 10 },
    };
    expect(() => fixture.outputs.update(fixture.projectId, { advanced: missing })).toThrow(HttpError);
    fixture.media.insert({
      id: 'media-img',
      kind: 'image',
      originalName: 'logo.png',
      path: 'media/library/media-img/asset.png',
      thumbPath: 'media/library/media-img/thumb.jpg',
      mime: 'image/png',
      width: 500,
      height: 500,
      durationMs: null,
      sizeBytes: 10,
      sha256: 'b'.repeat(64),
    });
    fixture.media.insert({
      id: 'media-vid',
      kind: 'video',
      originalName: 'clip.mp4',
      path: 'media/library/media-vid/asset.mp4',
      thumbPath: 'media/library/media-vid/thumb.jpg',
      mime: 'video/mp4',
      width: 500,
      height: 500,
      durationMs: 1000,
      sizeBytes: 10,
      sha256: 'c'.repeat(64),
    });
    expect(() => fixture.outputs.update(fixture.projectId, { advanced: missing })).toThrow(/ya no existe/);
    expect(() =>
      fixture.outputs.update(fixture.projectId, {
        advanced: { ...missing, watermark: { ...missing.watermark!, mediaId: 'media-vid' } },
      }),
    ).toThrow(/imagen/);
    const saved = fixture.outputs.update(fixture.projectId, {
      advanced: {
        ...DEFAULT_ADVANCED_OUTPUT_SETTINGS,
        watermark: { mediaId: 'media-img', corner: 'bl', widthRatio: 0.25, opacity: 0.7, marginPx: 20 },
        progressBar: { color: '#ffffff', heightPx: 6, position: 'bottom', marginPx: 0 },
        hookCard: { ...DEFAULT_HOOK_CARD_SETTINGS, text: 'Hola' },
      },
    });
    expect(saved.advanced.watermark?.mediaId).toBe('media-img');
    expect(fixture.outputsRepo.projectsUsingWatermark('media-img')).toEqual([fixture.projectId]);
    expect(fixture.outputsRepo.projectsUsingWatermark('media-vid')).toEqual([]);
  });

  it('receta: defaults, guardar y 422 al ejecutar con subtítulos sin transcripción', () => {
    expect(fixture.service.getConfig(fixture.projectId)).toEqual(DEFAULT_AUTO_EDIT_CONFIG);
    const saved = fixture.service.updateConfig(fixture.projectId, {
      ...DEFAULT_AUTO_EDIT_CONFIG,
      exportAfter: true,
    });
    expect(saved.exportAfter).toBe(true);
    expect(fixture.automations.get(fixture.projectId)?.exportAfter).toBe(true);

    const noTranscript = setupAuto(false);
    try {
      expect(() =>
        noTranscript.service.run(noTranscript.projectId),
      ).toThrowError(/Transcribe el vídeo/);
      noTranscript.service.updateConfig(noTranscript.projectId, {
        ...DEFAULT_AUTO_EDIT_CONFIG,
        enableSubtitles: true,
      });
      try {
        noTranscript.service.run(noTranscript.projectId);
        throw new Error('debía fallar');
      } catch (error) {
        expect((error as HttpError).statusCode).toBe(422);
      }
      // Con subtítulos desactivados sí se puede ejecutar (sin transcripción)
      noTranscript.service.updateConfig(noTranscript.projectId, {
        ...DEFAULT_AUTO_EDIT_CONFIG,
        enableSubtitles: false,
        removeFillers: false,
        exportAfter: false,
      });
      const jobId = noTranscript.service.run(noTranscript.projectId);
      expect(noTranscript.jobsRepo.byId(jobId)?.type).toBe('auto_edit');
    } finally {
      noTranscript.db.close();
      rmSync(noTranscript.dataDir, { recursive: true, force: true });
    }
  });

  it('auto_edit aplica silencios, muletillas y subtítulos con versiones', async () => {
    const config = testConfig({ DATA_DIR: fixture.dataDir });
    const job = fixture.jobsRepo.insert({
      id: 'auto-job',
      type: 'auto_edit',
      videoId: VIDEO_ID,
      payloadJson: JSON.stringify({
        projectId: fixture.projectId,
        config: { ...DEFAULT_AUTO_EDIT_CONFIG, exportAfter: false },
      }),
    });
    const exportsFake = { createQueued: () => { throw new Error('no debía exportar'); } } as unknown as ExportsService;
    const handler = createAutoEditHandler({
      config,
      db: fixture.db,
      projects: fixture.projects,
      videos: fixture.videos,
      transcripts: fixture.transcripts,
      silences: fixture.silences,
      projectService: fixture.projectService,
      outputs: fixture.outputs,
      exportsService: exportsFake,
      jobsRepo: fixture.jobsRepo,
      ffmpeg: ffmpeg.runner,
      logger,
    });
    const stages: string[] = [];
    await handler({
      job,
      signal: new AbortController().signal,
      progress: (_percent, stage) => stages.push(stage),
      decision: null,
      releaseLane: () => undefined,
      registerProcess: () => undefined,
    });
    const detail = fixture.projectService.detail(fixture.projectId);
    expect(detail.cuts.map((cut) => [cut.sourceInMs, cut.sourceOutMs, cut.reason])).toEqual([
      [500, 700, 'filler'],
      [2100, 3900, 'silence'],
    ]);
    expect(detail.timeline.outputDurationMs).toBe(8000);
    expect(fixture.outputs.get(fixture.projectId).subtitlesEnabled).toBe(true);
    const versions = fixture.projectService.versions(fixture.projectId);
    expect(versions.map((version) => version.label)).toEqual(
      expect.arrayContaining(['automatización: silencios', 'automatización: muletillas']),
    );
    expect(stages).toContain('silencios');
    expect(stages).toContain('muletillas');
    expect(stages).toContain('subtítulos');
    expect(stages.at(-1)).toBe('listo');
  });

  it('auto_edit sin cambios no crea versiones vacías y exportAfter encola el export', async () => {
    const config = testConfig({ DATA_DIR: fixture.dataDir });
    const calls: string[] = [];
    const exportsFake = {
      createQueued: (projectId: string) => {
        calls.push(projectId);
        return { exportId: 'exp-1', jobId: 'job-exp', status: 'queued' as const };
      },
    } as unknown as ExportsService;
    // silencios que se solapan con lo ya cortado? sin transcripción no hay muletillas
    const noTranscript = setupAuto(false);
    try {
      const noFfmpeg = {
        run: async () => ({ code: 0, aborted: false, stderr: '' }),
      } as unknown as FfmpegRunner;
      const job = noTranscript.jobsRepo.insert({
        id: 'auto-job-2',
        type: 'auto_edit',
        videoId: VIDEO_ID,
        payloadJson: JSON.stringify({
          projectId: noTranscript.projectId,
          config: {
            removeSilences: false,
            silencePreset: 'normal',
            removeFillers: false,
            enableSubtitles: false,
            exportAfter: true,
          },
        }),
      });
      const handler = createAutoEditHandler({
        config,
        db: noTranscript.db,
        projects: noTranscript.projects,
        videos: noTranscript.videos,
        transcripts: noTranscript.transcripts,
        silences: noTranscript.silences,
        projectService: noTranscript.projectService,
        outputs: noTranscript.outputs,
        exportsService: exportsFake,
        jobsRepo: noTranscript.jobsRepo,
        ffmpeg: noFfmpeg,
        logger,
      });
      await handler({
        job,
        signal: new AbortController().signal,
        progress: () => undefined,
        decision: null,
        releaseLane: () => undefined,
        registerProcess: () => undefined,
      });
      expect(calls).toEqual([noTranscript.projectId]);
      expect(noTranscript.projectService.versions(noTranscript.projectId)).toHaveLength(1);
      expect(noTranscript.outputs.get(noTranscript.projectId).subtitlesEnabled).toBe(false);
    } finally {
      noTranscript.db.close();
      rmSync(noTranscript.dataDir, { recursive: true, force: true });
    }
  });

  it('cancelar durante los silencios no muta el proyecto', async () => {
    const config = testConfig({ DATA_DIR: fixture.dataDir });
    const controller = new AbortController();
    const ffmpegCancel: FfmpegRunner = {
      run: async (options: { signal?: AbortSignal; onSpawn?: (controls: { pause: () => void; resume: () => void }) => void }) => {
        options.onSpawn?.({ pause: () => undefined, resume: () => undefined });
        controller.abort();
        return { code: null, aborted: true, stderr: '' };
      },
    } as unknown as FfmpegRunner;
    const job = fixture.jobsRepo.insert({
      id: 'auto-job-3',
      type: 'auto_edit',
      videoId: VIDEO_ID,
      payloadJson: JSON.stringify({
        projectId: fixture.projectId,
        config: DEFAULT_AUTO_EDIT_CONFIG,
      }),
    });
    const handler = createAutoEditHandler({
      config,
      db: fixture.db,
      projects: fixture.projects,
      videos: fixture.videos,
      transcripts: fixture.transcripts,
      silences: fixture.silences,
      projectService: fixture.projectService,
      outputs: fixture.outputs,
      exportsService: {} as ExportsService,
      jobsRepo: fixture.jobsRepo,
      ffmpeg: ffmpegCancel,
      logger,
    });
    await expect(
      handler({
        job,
        signal: controller.signal,
        progress: () => undefined,
        decision: null,
        releaseLane: () => undefined,
        registerProcess: () => undefined,
      }),
    ).rejects.toThrow();
    expect(fixture.projectService.detail(fixture.projectId).cuts).toHaveLength(0);
    expect(fixture.projectService.versions(fixture.projectId)).toHaveLength(1);
    expect(fixture.outputs.get(fixture.projectId).subtitlesEnabled).toBe(false);
  });
});

describe('WatchService', () => {
  let dataDir: string;
  let db: Db;
  let watchDir: string;
  let videoService: VideoService;
  let projectService: ProjectService;
  let jobsRepo: JobsRepo;
  let projects: ProjectsRepo;
  let watch: WatchService;
  let notified: number;
  let probe: MediaProbeFn;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'vs-watch-'));
    watchDir = join(dataDir, 'watch');
    mkdirSync(watchDir, { recursive: true });
    const config = testConfig({ DATA_DIR: dataDir });
    db = openDatabase(':memory:');
    runMigrations(db);
    const videos = createVideosRepo(db);
    projects = createProjectsRepo(db);
    const media = createMediaRepo(db);
    const transcripts = createTranscriptsRepo(db);
    const silences = createSilencesRepo(db);
    const jobs = { notifyNewJob: () => { notified += 1; } } as never;
    notified = 0;
    jobsRepo = createJobsRepo(db);
    projectService = new ProjectService({
      db,
      projects,
      cuts: createCutsRepo(db),
      versions: createVersionsRepo(db),
      silences,
      transcripts,
      overlays: createOverlaysRepo(db),
      media,
      videos,
      logger,
    });
    probe = (async (file: string) => {
      if (readFileSync(file, 'utf8').includes('corrupt')) throw new Error('ffprobe falló');
      return {
        durationMs: 5000,
        width: 1080,
        height: 1920,
        fps: 30,
        videoCodec: 'h264',
        audioCodec: 'aac',
        rotation: 0,
        raw: '{}',
      };
    }) as MediaProbeFn;
    videoService = new VideoService({ config, repo: videos, probe, logger });
    watch = new WatchService({
      config,
      videoService,
      projects: projectService,
      jobsRepo,
      jobs,
      imports: createWatchImportsRepo(db),
      settings: createSettingsRepo(db),
      logger,
      stableMs: 0,
    });
  });

  afterEach(() => {
    watch.stop();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('desactivada no escanea; activada ingiere por copia, crea proyecto y prepara', async () => {
    writeFileSync(join(watchDir, 'toma.mp4'), 'video-bueno');
    expect((await watch.scanOnce({ ignoreStability: true })).ingested).toBe(0);
    const state = watch.updateSettings({ enabled: true, createProject: true, prepare: true });
    expect(state.settings.enabled).toBe(true);
    expect(state.watchDir).toBe(watchDir);

    const result = await watch.scanOnce({ ignoreStability: true });
    expect(result).toMatchObject({ scanned: 1, ingested: 1, duplicates: 0, errors: 0 });
    const list = watch.getState().imports;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ path: 'toma.mp4', status: 'ingested' });
    expect(list[0]?.videoId).toBeTruthy();
    expect(existsSync(join(dataDir, 'uploads', list[0]!.videoId!, 'original.mp4'))).toBe(true);
    expect(projects.byVideo(list[0]!.videoId!)).not.toBeNull();
    expect(jobsRepo.list({ page: 1, pageSize: 10 }).data[0]).toMatchObject({ type: 'prepare_video' });
    expect(notified).toBeGreaterThanOrEqual(1);
    // el archivo original de watch no se toca
    expect(readFileSync(join(watchDir, 'toma.mp4'), 'utf8')).toBe('video-bueno');

    // segunda pasada no reprocesa
    const again = await watch.scanOnce({ ignoreStability: true });
    expect(again.ingested).toBe(0);
    expect(again.skipped).toBe(1);
    expect(watch.getState().imports).toHaveLength(1);
  });

  it('duplicado, archivo corrupto, extensión no vídeo y estabilidad', async () => {
    watch.updateSettings({ enabled: true, createProject: false, prepare: true });
    writeFileSync(join(watchDir, 'a.mp4'), 'mismo-contenido');
    expect((await watch.scanOnce({ ignoreStability: true })).ingested).toBe(1);

    writeFileSync(join(watchDir, 'copia.mp4'), 'mismo-contenido');
    expect((await watch.scanOnce({ ignoreStability: true })).duplicates).toBe(1);
    writeFileSync(join(watchDir, 'roto.mp4'), 'corrupt');
    expect((await watch.scanOnce({ ignoreStability: true })).errors).toBe(1);
    writeFileSync(join(watchDir, 'notas.txt'), 'hola');
    writeFileSync(join(watchDir, '.oculto.mp4'), 'x');
    const res = await watch.scanOnce({ ignoreStability: true });
    expect(res.scanned).toBe(3);
    expect(res.ingested).toBe(0);
    const imports = watch.getState().imports;
    expect(imports.map((item) => item.status)).toEqual(
      expect.arrayContaining(['ingested', 'duplicate', 'error']),
    );
    expect(imports.some((item) => item.path === 'notas.txt' || item.path === '.oculto.mp4')).toBe(false);

    watch.stop();
    writeFileSync(join(watchDir, 'nuevo.mp4'), 'nuevo-contenido');
    const first = await watch.scanOnce();
    expect(first.ingested).toBe(0);
    expect(first.skipped).toBeGreaterThanOrEqual(1);
    const second = await watch.scanOnce();
    expect(second.ingested).toBe(1);
  });
});
