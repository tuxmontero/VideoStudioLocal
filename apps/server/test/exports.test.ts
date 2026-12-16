import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import type { Job } from '@videostudio/shared';
import { testConfig } from '../src/config.js';
import { openDatabase, type Db } from '../src/db/client.js';
import { createCutsRepo, type CutsRepo } from '../src/db/edl-cuts.js';
import { createExportsRepo, type ExportsRepo } from '../src/db/exports.js';
import { createJobsRepo, type JobsRepo } from '../src/db/jobs.js';
import { createMediaRepo, type MediaRepo } from '../src/db/media.js';
import { createOutputSettingsRepo } from '../src/db/output-settings.js';
import { createOverlaysRepo, type OverlaysRepo } from '../src/db/overlays.js';
import { createProjectsRepo, type ProjectsRepo } from '../src/db/projects.js';
import { createSilencesRepo } from '../src/db/silences.js';
import { createTranscriptsRepo, type TranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo } from '../src/db/versions.js';
import { createVideosRepo, type VideosRepo } from '../src/db/videos.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import type { MediaProbeFn } from '../src/media/ffprobe.js';
import {
  buildAudioGraph,
  buildAudioPassArgs,
  buildExportEncodeArgs,
  buildLoudnormFilter,
} from '../src/services/audio-chain.js';
import { createExportHandler, ExportsService } from '../src/services/exports.js';
import type { FfmpegRunOptions, FfmpegRunner } from '../src/services/ffmpeg-runner.js';
import { OutputService } from '../src/services/output.js';
import type { RenderWorker, RenderWorkerOptions } from '../src/services/render-worker-client.js';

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

interface Fixture {
  db: Db;
  dataDir: string;
  config: ReturnType<typeof testConfig>;
  projects: ProjectsRepo;
  cuts: CutsRepo;
  videos: VideosRepo;
  transcripts: TranscriptsRepo;
  overlays: OverlaysRepo;
  media: MediaRepo;
  exports: ExportsRepo;
  jobsRepo: JobsRepo;
  outputs: OutputService;
  service: ExportsService;
}

const setup = (): Fixture => {
  const dataDir = mkdtempSync(join(tmpdir(), 'vs-exports-'));
  const config = testConfig({ DATA_DIR: dataDir });
  const db = openDatabase(':memory:');
  runMigrations(db);
  const projects = createProjectsRepo(db);
  const cuts = createCutsRepo(db);
  const videos = createVideosRepo(db);
  const transcripts = createTranscriptsRepo(db);
  const exports = createExportsRepo(db);
  const jobsRepo = createJobsRepo(db);
  const outputsRepo = createOutputSettingsRepo(db);
  const overlays = createOverlaysRepo(db);
  const media = createMediaRepo(db);

  videos.insert({
    id: VIDEO_ID,
    originalPath: `uploads/${VIDEO_ID}/original.mp4`,
    originalName: 'Toma.mp4',
    sha256: 'a'.repeat(64),
    sizeBytes: 1024,
    durationMs: 8000,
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

  const outputs = new OutputService({ config, outputs: outputsRepo, projects, media, logger });
  const service = new ExportsService({
    config,
    projects,
    cuts,
    videos,
    transcripts,
    overlays,
    media,
    exports,
    outputs,
    jobsRepo,
    logger,
  });

  return {
    db,
    dataDir,
    config,
    projects,
    cuts,
    videos,
    transcripts,
    overlays,
    media,
    exports,
    jobsRepo,
    outputs,
    service,
  };
};

describe('audio-chain', () => {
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

  it('corta por segmentos y concatena la voz', () => {
    const graph = buildAudioGraph(base);
    expect(graph.hasAudio).toBe(true);
    expect(graph.filterComplex).toContain('[0:a]atrim=start=0.000:end=2.000');
    expect(graph.filterComplex).toContain('[0:a]atrim=start=4.000:end=8.000');
    expect(graph.filterComplex).toContain('concat=n=2:v=0:a=1');
    expect(graph.filterComplex).toContain('aformat=sample_rates=48000:channel_layouts=stereo');
    expect(graph.filterComplex).toContain('[mixed]anull[out]');
  });

  it('añade EQ/compresor, denoise, música con ducking y loudnorm', () => {
    const graph = buildAudioGraph({
      ...base,
      denoise: true,
      eqCompressor: true,
      music: { volumeDb: -18, ducking: true, loop: true },
      normalize: true,
      printJson: true,
    });
    expect(graph.filterComplex).toContain('afftdn=nf=-25');
    expect(graph.filterComplex).toContain('highpass=f=80');
    expect(graph.filterComplex).toContain('acompressor=threshold=-18dB');
    expect(graph.filterComplex).toContain('volume=-18dB');
    expect(graph.filterComplex).toContain('sidechaincompress');
    expect(graph.filterComplex).toContain('amix=inputs=2');
    expect(graph.filterComplex).toContain('loudnorm=I=-14:TP=-1.5:LRA=11');
    expect(graph.filterComplex).toContain('print_format=json');
  });

  it('la segunda pasada de loudnorm usa los valores medidos', () => {
    const filter = buildLoudnormFilter(
      { inputI: -27.29, inputTp: -22.43, inputLra: 0.14, inputThresh: -37.43, targetOffset: 0.28 },
      false,
    );
    expect(filter).toContain('measured_I=-27.29');
    expect(filter).toContain('measured_TP=-22.43');
    expect(filter).toContain('offset=0.28');
    expect(filter).toContain('linear=true');
    expect(filter).not.toContain('print_format');
  });

  it('sin voz ni música no hay pista de audio', () => {
    expect(
      buildAudioGraph({ ...base, hasOriginalAudio: false, music: null }).hasAudio,
    ).toBe(false);
  });

  it('música sola es la entrada 0 y se repite si hace falta', () => {
    const graph = buildAudioGraph({
      ...base,
      hasOriginalAudio: false,
      music: { volumeDb: -12, ducking: true, loop: true },
      normalize: false,
    });
    expect(graph.filterComplex).toContain('[0:a]');
    expect(graph.filterComplex).not.toContain('sidechaincompress');
    expect(graph.filterComplex).toContain('atrim=duration=6.000');
    const pass = buildAudioPassArgs({
      ...base,
      hasOriginalAudio: false,
      music: { volumeDb: -12, ducking: true, loop: true },
      originalPath: '/data/original.mp4',
      musicPath: '/data/music.mp3',
      outputPath: '/tmp/audio.m4a',
    });
    const args = pass.args;
    expect(args.slice(0, 4)).toEqual(['-stream_loop', '-1', '-i', '/data/music.mp3']);
    expect(args).not.toContain('/data/original.mp4');
    expect(args).toContain('-filter_complex');
    expect(args).toContain('192k');
  });

  it('argumentos del mux final', () => {
    const args = buildExportEncodeArgs({
      videoPath: '/tmp/video.mov',
      audioPath: '/tmp/audio.m4a',
      outputPath: '/tmp/out.mp4',
      globalArgs: [],
      videoArgs: ['-c:v', 'h264_nvenc'],
    });
    expect(args).toContain('h264_nvenc');
    expect(args).toContain('+faststart');
    expect(args).toContain('1:a:0');
    expect(args.slice(-2)).toEqual(['-y', '/tmp/out.mp4']);

    const silent = buildExportEncodeArgs({
      videoPath: '/tmp/video.mov',
      audioPath: null,
      outputPath: '/tmp/out.mp4',
      globalArgs: ['-vaapi_device', '/dev/dri/renderD129'],
      videoArgs: ['-c:v', 'h264_vaapi'],
    });
    expect(silent).toContain('-vaapi_device');
    expect(silent).not.toContain('1:a:0');
    expect(silent).not.toContain('-c:a');
  });
});

describe('OutputService y ExportsService', () => {
  let fixture: Fixture;
  let projectId: string;

  beforeEach(() => {
    fixture = setup();
    projectId = fixture.service
      ? (() => {
          const project = fixture.projects.insert({
            id: 'project-1',
            name: 'Prueba F4',
            videoId: VIDEO_ID,
            silencePreset: 'normal',
          });
          return project.id;
        })()
      : '';
  });

  afterEach(() => {
    fixture.db.close();
    rmSync(fixture.dataDir, { recursive: true, force: true });
  });

  it('los ajustes de salida tienen defaults y validan la música', () => {
    const defaults = fixture.outputs.get(projectId);
    expect(defaults.subtitlesEnabled).toBe(false);
    expect(defaults.audio.normalize).toBe(true);

    const updated = fixture.outputs.update(projectId, { subtitlesEnabled: true });
    expect(updated.subtitlesEnabled).toBe(true);
    expect(fixture.outputs.get(projectId).subtitlesEnabled).toBe(true);

    const baseAudio = fixture.outputs.get(projectId).audio;
    expect(
      statusOf(() =>
        fixture.outputs.update(projectId, {
          audio: {
            ...baseAudio,
            music: { path: 'media/music/otro/cancion.mp3', originalName: 'cancion.mp3' },
          },
        }),
      ),
    ).toBe(400);
    expect(
      statusOf(() =>
        fixture.outputs.update(projectId, {
          audio: {
            ...baseAudio,
            music: { path: `media/music/${projectId}/no-existe.mp3`, originalName: 'x.mp3' },
          },
        }),
      ),
    ).toBe(422);

    const dir = join(fixture.dataDir, 'media', 'music', projectId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cancion.mp3'), 'audio');
    const withMusic = fixture.outputs.update(projectId, {
      audio: {
        ...baseAudio,
        music: { path: `media/music/${projectId}/cancion.mp3`, originalName: 'cancion.mp3' },
      },
    });
    expect(withMusic.audio.music?.originalName).toBe('cancion.mp3');
  });

  it('exporta con snapshot de timeline, subtítulos y audio', () => {
    fixture.cuts.insert({
      id: 'cut-1',
      projectId,
      sourceInMs: 2000,
      sourceOutMs: 4000,
      enabled: true,
      reason: 'manual',
      payload: null,
    });
    const first = fixture.service.createQueued(projectId);
    expect(first.status).toBe('queued');
    const exportRow = fixture.exports.byId(first.exportId);
    expect(exportRow?.jobId).toBe(first.jobId);
    expect(exportRow?.status).toBe('queued');
    const job = fixture.jobsRepo.byId(first.jobId);
    expect(job?.type).toBe('export_video');
    const params = JSON.parse(fixture.exports.params(first.exportId) ?? '{}') as {
      timeline: { outputDurationMs: number; segments: unknown[] };
      subtitlesEnabled: boolean;
      words: unknown[];
    };
    expect(params.timeline.outputDurationMs).toBe(6000);
    expect(params.timeline.segments).toHaveLength(2);
    expect(params.subtitlesEnabled).toBe(false);
    expect(params.words).toEqual([]);

    expect(statusOf(() => fixture.service.createQueued(projectId))).toBe(409);

    // Con transcripción y subtítulos: se copian las palabras al snapshot.
    fixture.exports.update(first.exportId, { status: 'error' });
    fixture.transcripts.replace({
      id: 'tr-1',
      videoId: VIDEO_ID,
      language: 'es',
      model: 'small',
      durationMs: 8000,
      words: [
        { word: 'hola', startMs: 100, endMs: 400, probability: 0.9, isFiller: false },
        { word: 'mundo', startMs: 5000, endMs: 5400, probability: 0.9, isFiller: false },
      ],
    });
    fixture.outputs.update(projectId, { subtitlesEnabled: true });
    const second = fixture.service.createQueued(projectId);
    const params2 = JSON.parse(fixture.exports.params(second.exportId) ?? '{}') as {
      words: unknown[];
      subtitlesEnabled: boolean;
    };
    expect(params2.subtitlesEnabled).toBe(true);
    expect(params2.words).toHaveLength(2);
  });

  it('el snapshot del export incluye los overlays resueltos', () => {
    fixture.media.insert({
      id: 'media-1',
      kind: 'image',
      originalName: 'logo.png',
      path: 'media/library/media-1/asset.png',
      thumbPath: 'media/library/media-1/thumb.jpg',
      mime: 'image/png',
      width: 1080,
      height: 1920,
      durationMs: null,
      sizeBytes: 512,
      sha256: 'b'.repeat(64),
    });
    fixture.overlays.insert({
      id: 'ov-1',
      projectId,
      kind: 'image',
      mediaId: 'media-1',
      label: 'Logo',
      anchorKind: 'time',
      wordStartIdx: null,
      wordEndIdx: null,
      sourceStartMs: 100,
      sourceEndMs: 1100,
      configJson: JSON.stringify({
        layout: 'pip',
        rect: null,
        corner: 'tr',
        opacity: 1,
        animation: 'fade',
        animationMs: 300,
        loop: false,
        zIndex: 10,
      }),
    });
    const created = fixture.service.createQueued(projectId);
    const params = JSON.parse(fixture.exports.params(created.exportId) ?? '{}') as {
      overlays: Array<{
        id: string;
        mediaPath: string | null;
        outputWindow: { startMs: number; endMs: number } | null;
        orphaned: boolean;
      }>;
    };
    expect(params.overlays).toHaveLength(1);
    expect(params.overlays[0]).toMatchObject({
      id: 'ov-1',
      mediaPath: 'media/library/media-1/asset.png',
      outputWindow: { startMs: 100, endMs: 1100 },
      orphaned: false,
    });
  });

  it('el snapshot del export incluye la composición avanzada y la marca de agua', () => {
    fixture.media.insert({
      id: 'media-wm',
      kind: 'image',
      originalName: 'marca.png',
      path: 'media/library/media-wm/asset.png',
      thumbPath: 'media/library/media-wm/thumb.jpg',
      mime: 'image/png',
      width: 512,
      height: 512,
      durationMs: null,
      sizeBytes: 100,
      sha256: 'd'.repeat(64),
    });
    fixture.outputs.update(projectId, {
      advanced: {
        transition: { type: 'fade', durationMs: 300 },
        watermark: { mediaId: 'media-wm', corner: 'tr', widthRatio: 0.2, opacity: 0.8, marginPx: 20 },
        progressBar: { color: '#ffffff', heightPx: 6, position: 'bottom', marginPx: 0 },
        hookCard: {
          text: 'Gancho',
          durationMs: 2500,
          position: 'center',
          fontSize: 76,
          color: '#ffffff',
          backgroundColor: '#09090b',
          backgroundOpacity: 0.72,
          animation: 'pop',
          uppercase: false,
        },
      },
    });
    const created = fixture.service.createQueued(projectId);
    const params = JSON.parse(fixture.exports.params(created.exportId) ?? '{}') as {
      advanced: { transition: { type: string }; watermark: { mediaId: string } | null };
      watermarkMediaPath: string | null;
    };
    expect(params.advanced.transition.type).toBe('fade');
    expect(params.advanced.watermark?.mediaId).toBe('media-wm');
    expect(params.watermarkMediaPath).toBe('media/library/media-wm/asset.png');
  });

  it('sin transcripción con subtítulos activos devuelve 422', () => {
    fixture.outputs.update(projectId, { subtitlesEnabled: true });
    expect(statusOf(() => fixture.service.createQueued(projectId))).toBe(422);
  });

  it('sin tramos conservados devuelve 422', () => {
    fixture.cuts.insert({
      id: 'cut-full',
      projectId,
      sourceInMs: 0,
      sourceOutMs: 8000,
      enabled: true,
      reason: 'manual',
      payload: null,
    });
    expect(statusOf(() => fixture.service.createQueued(projectId))).toBe(422);
  });

  it('el estado del export sigue al job (pausa) y borrar uno activo da 409', async () => {
    const created = fixture.service.createQueued(projectId);
    fixture.jobsRepo.pause(created.jobId);
    expect(fixture.service.get(created.exportId).status).toBe('paused');
    expect(await fixture.service.remove(created.exportId).catch((error: HttpError) => error.statusCode)).toBe(409);

    fixture.jobsRepo.resume(created.jobId, 'running');
    fixture.jobsRepo.finish(created.jobId, 'done');
    fixture.exports.update(created.exportId, {
      status: 'done',
      filePath: `exports/${created.exportId}.mp4`,
    });
    const finalPath = join(fixture.dataDir, 'exports', `${created.exportId}.mp4`);
    mkdirSync(join(fixture.dataDir, 'exports'), { recursive: true });
    writeFileSync(finalPath, 'mp4');
    expect(fixture.service.get(created.exportId).fileUrl).toBe(
      `/exports/${created.exportId}.mp4`,
    );
    await fixture.service.remove(created.exportId);
    expect(existsSync(finalPath)).toBe(false);
    expect(statusOf(() => fixture.service.get(created.exportId))).toBe(404);
  });
});

describe('Job export_video', () => {
  let fixture: Fixture;
  let projectId: string;
  let exportId: string;
  let jobId: string;
  let calls: string[][];

  const makeHandler = (options: {
    render?: (input: RenderWorkerOptions) => Promise<void>;
    ffmpegOverride?: (input: FfmpegRunOptions) => Promise<{ code: number | null; stderr: string; aborted: boolean }>;
  } = {}) => {
    const renderWorker: RenderWorker = {
      render:
        options.render ??
        (async (input) => {
          input.onSpawn?.({ pause: () => undefined, resume: () => undefined });
          writeFileSync(String((input.input as { outputLocation?: string }).outputLocation ?? ''), 'prores');
          input.onProgress(0.5);
        }),
    };
    const ffmpeg = {
      run: async (input: FfmpegRunOptions) => {
        calls.push(input.args);
        if (options.ffmpegOverride) return options.ffmpegOverride(input);
        input.onProgress?.(0.5);
        const last = input.args[input.args.length - 1] ?? '';
        if (input.args.includes('-filter_complex')) {
          if (last === '-') {
            return {
              code: 0,
              aborted: false,
              stderr: JSON.stringify({
                input_i: '-27.29',
                input_tp: '-3.1',
                input_lra: '1.2',
                input_thresh: '-37.43',
                target_offset: '0.1',
              }),
            };
          }
          writeFileSync(last, 'audio');
          return { code: 0, aborted: false, stderr: '' };
        }
        writeFileSync(last, 'encoded');
        return { code: 0, aborted: false, stderr: '' };
      },
    } as unknown as FfmpegRunner;
    const probe = (async () => ({
      durationMs: 5980,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      rotation: 0,
      raw: '{}',
    })) as MediaProbeFn;
    return createExportHandler({
      config: fixture.config,
      exports: fixture.exports,
      jobsRepo: fixture.jobsRepo,
      ffmpeg,
      probe,
      renderWorker,
      logger,
    });
  };

  const context = (signal: AbortSignal, progress: (p: number, s: string) => void) => {
    const job = fixture.jobsRepo.byId(jobId) as Job;
    return {
      job,
      signal,
      progress,
      decision: {
        lane: 'nvenc' as const,
        encoder: 'h264_nvenc',
        device: '',
        globalArgs: [],
        videoArgs: ['-c:v', 'h264_nvenc'],
        reason: 'test',
      },
      releaseLane: () => undefined,
      registerProcess: () => undefined,
    };
  };

  beforeEach(() => {
    fixture = setup();
    calls = [];
    projectId = fixture.projects.insert({
      id: 'project-1',
      name: 'Prueba F4',
      videoId: VIDEO_ID,
      silencePreset: 'normal',
    }).id;
    fixture.cuts.insert({
      id: 'cut-1',
      projectId,
      sourceInMs: 2000,
      sourceOutMs: 4000,
      enabled: true,
      reason: 'manual',
      payload: null,
    });
    const created = fixture.service.createQueued(projectId);
    exportId = created.exportId;
    jobId = created.jobId;
  });

  afterEach(() => {
    fixture.db.close();
    rmSync(fixture.dataDir, { recursive: true, force: true });
  });

  it('renderiza, procesa audio en dos pasadas, codifica y limpia temporales', async () => {
    const stages: string[] = [];
    const handler = makeHandler();
    await handler(context(new AbortController().signal, (_p, stage) => stages.push(stage)));

    const row = fixture.exports.byId(exportId);
    expect(row?.status).toBe('done');
    expect(row?.progress).toBe(100);
    expect(row?.encoder).toBe('h264_nvenc');
    expect(row?.lane).toBe('nvenc');
    expect(row?.filePath).toBe(`exports/${exportId}.mp4`);
    expect(row?.durationMs).toBe(5980);
    expect(row?.sizeBytes).toBeGreaterThan(0);
    expect(existsSync(join(fixture.dataDir, 'exports', `${exportId}.mp4`))).toBe(true);
    expect(existsSync(join(fixture.dataDir, 'temp', 'exports', exportId))).toBe(false);
    expect(stages).toContain('render');
    expect(stages).toContain('audio');
    expect(stages).toContain('encode');
    expect(stages.at(-1)).toBe('listo');

    // medición loudnorm + aplicación audio + encode final
    expect(calls).toHaveLength(3);
    expect(calls[0].join(' ')).toContain('print_format=json');
    expect(calls[0]).toContain('-f');
    expect(calls[0]).toContain('null');
    expect(calls[1].join(' ')).toContain('measured_I=-27.29');
    expect(calls[2]).toContain('h264_nvenc');
    expect(calls[2]).toContain('+faststart');
    expect(calls[2]).toContain('1:a:0');
  });

  it('vídeo sin audio se exporta sin pista de audio', async () => {
    // Proyecto sin audio original: nuevo proyecto y export.
    const videoId2 = 'video-2';
    fixture.videos.insert({
      id: videoId2,
      originalPath: `uploads/${videoId2}/original.mp4`,
      originalName: 'Mudo.mp4',
      sha256: 'b'.repeat(64),
      sizeBytes: 1024,
      durationMs: 8000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: null,
      rotation: 0,
      probeJson: null,
      status: 'ready',
    });
    mkdirSync(join(fixture.dataDir, 'uploads', videoId2), { recursive: true });
    writeFileSync(join(fixture.dataDir, 'uploads', videoId2, 'original.mp4'), 'original');
    const project2 = fixture.projects.insert({
      id: 'project-2',
      name: 'Mudo',
      videoId: videoId2,
      silencePreset: 'normal',
    }).id;
    const created = fixture.service.createQueued(project2);
    exportId = created.exportId;
    jobId = created.jobId;

    const handler = makeHandler();
    await handler(context(new AbortController().signal, () => undefined));

    expect(fixture.exports.byId(exportId)?.status).toBe('done');
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('1:a:0');
  });

  it('cancelar marca cancelled y limpia temporales', async () => {
    const controller = new AbortController();
    const handler = makeHandler({
      render: async (input) => {
        input.onSpawn?.({ pause: () => undefined, resume: () => undefined });
        controller.abort();
        throw new Error('Export cancelado.');
      },
    });
    await expect(handler(context(controller.signal, () => undefined))).rejects.toThrow();
    const row = fixture.exports.byId(exportId);
    expect(row?.status).toBe('cancelled');
    expect(row?.error).toBe('Export cancelado.');
    expect(existsSync(join(fixture.dataDir, 'temp', 'exports', exportId))).toBe(false);
    expect(existsSync(join(fixture.dataDir, 'exports', `${exportId}.mp4`))).toBe(false);
  });

  it('un fallo de Remotion deja el export en error con mensaje', async () => {
    const handler = makeHandler({
      render: async () => {
        throw new Error('Chrome no arrancó');
      },
    });
    await expect(
      handler(context(new AbortController().signal, () => undefined)),
    ).rejects.toThrow('Chrome no arrancó');
    const row = fixture.exports.byId(exportId);
    expect(row?.status).toBe('error');
    expect(row?.error).toContain('Chrome no arrancó');
    expect(existsSync(join(fixture.dataDir, 'temp', 'exports', exportId))).toBe(false);
  });
});
