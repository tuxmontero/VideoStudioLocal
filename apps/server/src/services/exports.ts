import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  AnnotationConfigSchema,
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  EXPORT_FORMATS,
  AdvancedOutputSettingsSchema,
  AudioSettingsSchema,
  MediaOverlayConfigSchema,
  SubtitleStyleSchema,
  TimelineSchema,
  TranscriptWordSchema,
  buildExportProps,
  computeOverlayState,
  deriveTimeline,
  parseLoudnormJson,
  type ExportRecord,
  type ExportFormat,
  type OverlayForExport,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { CutsRepo } from '../db/edl-cuts.js';
import type { ExportsRepo } from '../db/exports.js';
import type { JobsRepo } from '../db/jobs.js';
import type { MediaRepo } from '../db/media.js';
import type { OverlaysRepo } from '../db/overlays.js';
import type { ProjectsRepo } from '../db/projects.js';
import type { TranscriptsRepo } from '../db/transcripts.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import { resolveSafePath } from '../media/paths.js';
import type { MediaProbeFn } from '../media/ffprobe.js';
import {
  buildAudioPassArgs,
  buildExportEncodeArgs,
  type AudioGraphOptions,
} from './audio-chain.js';
import type { FfmpegRunner } from './ffmpeg-runner.js';
import { requireLane, type JobHandler } from './jobs.js';
import type { OutputService } from './output.js';
import type { RenderWorker } from './render-worker-client.js';

const ExportParamsSchema = z.object({
  version: z.literal(1),
  format: z.enum(EXPORT_FORMATS),
  projectName: z.string(),
  videoId: z.string(),
  originalName: z.string(),
  originalPath: z.string(),
  hasOriginalAudio: z.boolean(),
  timeline: TimelineSchema,
  subtitlesEnabled: z.boolean(),
  style: SubtitleStyleSchema,
  audio: AudioSettingsSchema,
  words: z.array(TranscriptWordSchema),
  transcriptId: z.string().nullable(),
  advanced: AdvancedOutputSettingsSchema.default(DEFAULT_ADVANCED_OUTPUT_SETTINGS),
  watermarkMediaPath: z.string().nullable().default(null),
  overlays: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(['image', 'video', 'annotation']),
      mediaPath: z.string().nullable(),
      mediaDurationMs: z.number().int().min(0).nullable().optional(),
      outputWindow: z
        .object({ startMs: z.number().int().min(0), endMs: z.number().int().min(0) })
        .nullable(),
      orphaned: z.boolean(),
      config: z.union([MediaOverlayConfigSchema, AnnotationConfigSchema]),
    }),
  ).default([]),
  createdAt: z.number().int(),
});
export type ExportParams = z.infer<typeof ExportParamsSchema>;

interface ExportsServiceDeps {
  config: Config;
  projects: ProjectsRepo;
  cuts: CutsRepo;
  videos: VideosRepo;
  transcripts: TranscriptsRepo;
  overlays: OverlaysRepo;
  media: MediaRepo;
  exports: ExportsRepo;
  outputs: OutputService;
  jobsRepo: JobsRepo;
  logger: Logger;
}

export class ExportsService {
  constructor(private readonly deps: ExportsServiceDeps) {}

  createQueued(projectId: string, format: ExportFormat = 'h264'): {
    exportId: string;
    jobId: string;
    status: 'queued';
  } {
    const { projects, cuts, videos, transcripts, overlays, media, exports, outputs, jobsRepo, logger } =
      this.deps;
    const project = projects.byId(projectId);
    if (!project) throw new HttpError(404, 'Proyecto no encontrado.');
    const video = videos.byId(project.videoId);
    if (!video) throw new HttpError(404, 'El vídeo del proyecto ya no existe.');
    if (!video.durationMs) throw new HttpError(422, 'El vídeo no tiene duración conocida.');
    const originalPath = videos.originalPath(video.id);
    if (!originalPath) throw new HttpError(422, 'El vídeo no tiene ruta de original.');

    if (exports.activeForProject(projectId)) {
      throw new HttpError(409, 'Ya hay una exportación en curso para este proyecto.');
    }

    const settings = outputs.get(projectId);
    outputs.validateMusic(projectId, settings.audio);
    outputs.validateWatermark(settings.advanced);
    const watermarkAsset = settings.advanced.watermark
      ? media.byId(settings.advanced.watermark.mediaId)
      : null;
    if (settings.advanced.watermark && !watermarkAsset) {
      throw new HttpError(422, 'La imagen de la marca de agua ya no existe.');
    }

    const header = transcripts.byVideo(video.id);
    const words = header ? transcripts.words(video.id) : [];
    if (settings.subtitlesEnabled) {
      if (!header) {
        throw new HttpError(
          422,
          'Transcribe el vídeo (o desactiva los subtítulos) antes de exportar.',
        );
      }
      if (words.length === 0) {
        throw new HttpError(
          422,
          'La transcripción está vacía; desactiva los subtítulos o vuelve a transcribir.',
        );
      }
    }

    const cutRecords = cuts.list(projectId);
    const timeline = deriveTimeline(
      cutRecords.map((cut) => ({
        id: cut.id,
        sourceInMs: cut.sourceInMs,
        sourceOutMs: cut.sourceOutMs,
        enabled: cut.enabled,
        reason: cut.reason,
      })),
      video.durationMs,
    );
    if (!timeline.segments.length || timeline.outputDurationMs <= 0) {
      throw new HttpError(422, 'La EDL no deja ningún tramo que exportar.');
    }

    const edlCuts = cutRecords.map((cut) => ({
      id: cut.id,
      sourceInMs: cut.sourceInMs,
      sourceOutMs: cut.sourceOutMs,
      enabled: cut.enabled,
      reason: cut.reason,
    }));
    const overlayRows = overlays.list(projectId);
    const transcriptWords = header ? words : undefined;
    const exportOverlays: OverlayForExport[] = overlayRows.map((row) => {
      const state = computeOverlayState(
        {
          anchorKind: row.anchorKind,
          wordStartIdx: row.wordStartIdx,
          wordEndIdx: row.wordEndIdx,
          sourceStartMs: row.sourceStartMs,
          sourceEndMs: row.sourceEndMs,
          kind: row.kind,
          mediaId: row.mediaId,
        },
        {
          timeline,
          cuts: edlCuts,
          sourceDurationMs: video.durationMs ?? 0,
          words: transcriptWords,
        },
      );
      const parsed = JSON.parse(row.configJson) as unknown;
      const config =
        row.kind === 'annotation'
          ? AnnotationConfigSchema.parse(parsed)
          : MediaOverlayConfigSchema.parse(parsed);
      const linked = row.mediaId ? media.byId(row.mediaId) : null;
      return {
        id: row.id,
        kind: row.kind,
        mediaPath: linked?.path ?? null,
        mediaDurationMs: linked?.durationMs ?? null,
        outputWindow: state.outputWindow,
        orphaned: row.kind !== 'annotation' && !linked,
        config,
      };
    });

    const params: ExportParams = {
      version: 1,
      format,
      projectName: project.name,
      videoId: video.id,
      originalName: video.originalName,
      originalPath,
      hasOriginalAudio: Boolean(video.audioCodec),
      timeline,
      subtitlesEnabled: settings.subtitlesEnabled,
      style: settings.subtitleStyle,
      audio: settings.audio,
      words: settings.subtitlesEnabled ? words : [],
      transcriptId: header?.id ?? null,
      advanced: settings.advanced,
      watermarkMediaPath: watermarkAsset?.path ?? null,
      overlays: exportOverlays,
      createdAt: Date.now(),
    };

    const exportId = randomUUID();
    const jobId = randomUUID();
    jobsRepo.insert({
      id: jobId,
      type: 'export_video',
      videoId: video.id,
      payloadJson: JSON.stringify({ exportId, projectId, format }),
    });
    exports.insert({ id: exportId, projectId, jobId, paramsJson: JSON.stringify(params) });
    logger.info({ projectId, exportId, jobId }, 'export encolado');
    return { exportId, jobId, status: 'queued' };
  }

  list(projectId: string): ExportRecord[] {
    if (!this.deps.projects.byId(projectId)) {
      throw new HttpError(404, 'Proyecto no encontrado.');
    }
    return this.deps.exports.listByProject(projectId).map((row) => this.decorate(row));
  }

  get(id: string): ExportRecord {
    return this.decorate(this.requireExport(id));
  }

  async remove(id: string): Promise<void> {
    const row = this.requireExport(id);
    if (['queued', 'running', 'paused'].includes(row.status)) {
      throw new HttpError(409, 'Cancela el export antes de borrarlo.');
    }
    if (row.filePath) {
      const absolute = resolveSafePath(this.deps.config.DATA_DIR, row.filePath);
      await rm(absolute, { force: true }).catch(() => undefined);
    }
    const partPath = join(this.deps.config.DATA_DIR, 'exports', `${id}.part.mp4`);
    await rm(partPath, { force: true }).catch(() => undefined);
    this.deps.exports.delete(id);
  }

  /** El estado del job manda en vivo (pausa/reanudación/cancelación). */
  private decorate(row: ExportRecord): ExportRecord {
    if (!row.jobId) return row;
    const job = this.deps.jobsRepo.byId(row.jobId);
    if (!job) return row;
    return {
      ...row,
      status: job.status,
      progress: job.progress,
      stage: job.stage,
      error: row.error ?? job.error,
      startedAt: row.startedAt ?? job.startedAt,
      finishedAt: row.finishedAt ?? job.finishedAt,
    };
  }

  private requireExport(id: string): ExportRecord {
    const row = this.deps.exports.byId(id);
    if (!row) throw new HttpError(404, 'Export no encontrado.');
    return row;
  }
}

interface ExportHandlerDeps {
  config: Config;
  exports: ExportsRepo;
  jobsRepo: JobsRepo;
  ffmpeg: FfmpegRunner;
  probe: MediaProbeFn;
  renderWorker: RenderWorker;
  logger: Logger;
}

interface ExportJobPayload {
  exportId?: string;
  projectId?: string;
  format?: string;
}

/**
 * Job export_video: Remotion renderiza el vídeo (sin audio) a un ProRes
 * temporal, FFmpeg construye el audio con la cadena elegida y el encode final
 * usa el carril reservado (NVENC preferido). Los temporales se borran siempre.
 */
export function createExportHandler(deps: ExportHandlerDeps): JobHandler {
  return async (ctx) => {
    const { config, exports, jobsRepo, ffmpeg, probe, renderWorker, logger } = deps;

    let payload: ExportJobPayload = {};
    try {
      payload = JSON.parse(jobsRepo.payload(ctx.job.id) ?? '{}') as ExportJobPayload;
    } catch {
      payload = {};
    }
    const exportId = payload.exportId;
    if (!exportId) throw new Error('El job de export no tiene exportId.');
    const row = exports.byId(exportId);
    if (!row) throw new Error('El export del job ya no existe.');
    const paramsJson = exports.params(exportId);
    if (!paramsJson) throw new Error('El export no tiene parámetros guardados.');
    const params = ExportParamsSchema.parse(JSON.parse(paramsJson));
    const decision = requireLane(ctx);

    const progress = (percent: number, stage: string): void => {
      const clamped = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
      exports.update(exportId, { status: 'running', progress: clamped, stage });
      ctx.progress(clamped, stage);
    };

    const tempDir = join(config.DATA_DIR, 'temp', 'exports', exportId);
    const videoPath = join(tempDir, 'video.mov');
    const audioPath = join(tempDir, 'audio.m4a');
    const exportsDir = join(config.DATA_DIR, 'exports');
    const finalPath = join(exportsDir, `${exportId}.mp4`);
    const partPath = join(exportsDir, `${exportId}.part.mp4`);

    try {
      exports.update(exportId, {
        status: 'running',
        startedAt: Date.now(),
        encoder: decision.encoder,
        lane: decision.lane,
      });
      progress(2, 'preparando');
      await mkdir(tempDir, { recursive: true });
      await mkdir(exportsDir, { recursive: true });

      // --- 1. Render de vídeo (Remotion, sin audio) -------------------------
      const originalUrl = `http://127.0.0.1:${config.PORT}/original/${params.originalPath.replace(/^uploads\//, '')}`;
      const props = buildExportProps({
        timeline: params.timeline,
        videoUrl: originalUrl,
        words: params.words,
        subtitlesEnabled: params.subtitlesEnabled,
        style: params.style,
        muted: true,
        overlays: params.overlays,
        mediaBaseUrl: `http://127.0.0.1:${config.PORT}`,
        advanced: params.advanced,
        watermarkMediaPath: params.watermarkMediaPath,
      });
      if (props.durationInFrames <= 0) throw new Error('No hay fotogramas que renderizar.');

      progress(4, 'render');
      await renderWorker.render({
        input: { props, outputLocation: videoPath },
        signal: ctx.signal,
        onProgress: (fraction) => progress(4 + fraction * 58, 'render'),
        onSpawn: ctx.registerProcess,
      });
      ctx.registerProcess(null);
      if (ctx.signal.aborted) throw new Error('Export cancelado.');
      if (!existsSync(videoPath)) throw new Error('Remotion no generó el vídeo intermedio.');

      // --- 2. Audio (cadena FFmpeg) ----------------------------------------
      const music = params.audio.music;
      const hasAudio = params.hasOriginalAudio || music !== null;
      let audioReady = false;
      if (hasAudio) {
        const originalAbsolute = resolveSafePath(config.DATA_DIR, params.originalPath);
        if (!existsSync(originalAbsolute)) {
          throw new Error('El original del proyecto ya no existe.');
        }
        const musicAbsolute = music
          ? resolveSafePath(config.DATA_DIR, music.path)
          : null;
        if (musicAbsolute && !existsSync(musicAbsolute)) {
          throw new Error('La música elegida ya no existe en /data.');
        }
        const baseOptions: AudioGraphOptions = {
          segments: params.timeline.segments.map((segment) => ({
            sourceInMs: segment.sourceInMs,
            sourceOutMs: segment.sourceOutMs,
          })),
          outputDurationMs: params.timeline.outputDurationMs,
          hasOriginalAudio: params.hasOriginalAudio,
          denoise: params.audio.denoise,
          eqCompressor: params.audio.eqCompressor,
          music: music
            ? {
                volumeDb: params.audio.musicVolumeDb,
                ducking: params.audio.ducking,
                loop: params.audio.loop,
              }
            : null,
          normalize: params.audio.normalize,
          measurement: null,
          transition: params.advanced.transition,
        };

        progress(64, 'audio');
        let normalizationSkipped = false;
        let measurement = null as Awaited<ReturnType<typeof parseLoudnormJson>>;
        if (params.audio.normalize) {
          const measureArgs = buildAudioPassArgs({
            ...baseOptions,
            originalPath: originalAbsolute,
            musicPath: musicAbsolute,
            outputPath: null,
            printJson: true,
          }).args;
          const measured = await ffmpeg.run({
            args: measureArgs,
            logLevel: 'info',
            durationMs: params.timeline.outputDurationMs,
            signal: ctx.signal,
            onSpawn: ctx.registerProcess,
            onProgress: (fraction) => progress(64 + fraction * 8, 'audio'),
          });
          ctx.registerProcess(null);
          if (ctx.signal.aborted) throw new Error('Export cancelado.');
          measurement = parseLoudnormJson(measured.stderr);
          if (!measurement) normalizationSkipped = true;
        }

        const applyArgs = buildAudioPassArgs({
          ...baseOptions,
          originalPath: originalAbsolute,
          musicPath: musicAbsolute,
          outputPath: audioPath,
          normalize: params.audio.normalize && !normalizationSkipped,
          measurement,
        }).args;
        await ffmpeg.run({
          args: applyArgs,
          durationMs: params.timeline.outputDurationMs,
          signal: ctx.signal,
          onSpawn: ctx.registerProcess,
          onProgress: (fraction) => progress(72 + fraction * 10, 'audio'),
        });
        ctx.registerProcess(null);
        if (ctx.signal.aborted) throw new Error('Export cancelado.');
        if (!existsSync(audioPath)) throw new Error('FFmpeg no generó el audio del export.');
        audioReady = true;
        if (normalizationSkipped) {
          logger.warn({ exportId }, 'loudnorm no medible (silencio); export sin normalizar');
        }
      }

      // --- 3. Encode final con el carril reservado -------------------------
      progress(82, 'encode');
      const encodeArgs = buildExportEncodeArgs({
        videoPath,
        audioPath: audioReady ? audioPath : null,
        outputPath: partPath,
        globalArgs: decision.globalArgs,
        videoArgs: decision.videoArgs,
      });
      await ffmpeg.run({
        args: encodeArgs,
        durationMs: params.timeline.outputDurationMs,
        signal: ctx.signal,
        onSpawn: ctx.registerProcess,
        onProgress: (fraction) => progress(82 + fraction * 16, 'encode'),
      });
      ctx.registerProcess(null);
      if (ctx.signal.aborted) throw new Error('Export cancelado.');
      if (!existsSync(partPath)) throw new Error('FFmpeg no generó el fichero final.');

      await rename(partPath, finalPath);
      const fileStat = await stat(finalPath);
      let durationMs = params.timeline.outputDurationMs;
      try {
        const probed = await probe(finalPath);
        if (probed.durationMs) durationMs = probed.durationMs;
      } catch {
        // la duración esperada de la timeline es suficiente
      }

      const relativePath = `exports/${exportId}.mp4`;
      exports.update(exportId, {
        status: 'done',
        progress: 100,
        stage: 'listo',
        filePath: relativePath,
        sizeBytes: fileStat.size,
        durationMs,
        error: null,
        finishedAt: Date.now(),
        encoder: decision.encoder,
        lane: decision.lane,
      });
      ctx.progress(100, 'listo');
      logger.info(
        {
          exportId,
          encoder: decision.encoder,
          lane: decision.lane,
          durationMs,
          bytes: fileStat.size,
        },
        'export terminado',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cancelled = ctx.signal.aborted;
      exports.update(exportId, {
        status: cancelled ? 'cancelled' : 'error',
        error: cancelled ? 'Export cancelado.' : message.slice(0, 500),
        finishedAt: Date.now(),
      });
      await rm(partPath, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
