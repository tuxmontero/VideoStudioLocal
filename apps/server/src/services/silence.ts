import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  SILENCE_PRESETS,
  parseMeanVolume,
  parseSilenceOutput,
  pickAnalysisGain,
  planSilenceCuts,
  type SilencePreset,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { JobsRepo } from '../db/jobs.js';
import type { ProjectsRepo } from '../db/projects.js';
import type { SilencesRepo } from '../db/silences.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import { resolveSafePath } from '../media/paths.js';
import type { FfmpegRunner, ProcessControls } from './ffmpeg-runner.js';
import type { JobHandler } from './jobs.js';

interface DetectDeps {
  config: Config;
  projects: ProjectsRepo;
  videos: VideosRepo;
  silences: SilencesRepo;
  jobsRepo: JobsRepo;
  runner: FfmpegRunner;
  logger: Logger;
}

export interface SilenceAnalysisOptions {
  originalPath: string;
  durationMs: number;
  presetName: SilencePreset;
  runner: FfmpegRunner;
  /** Sustituye el umbral del preset (útil con ruido de fondo). */
  noiseDb?: number;
  signal?: AbortSignal;
  onSpawn?: (controls: ProcessControls | null) => void;
  onProgress?: (fraction: number, stage: 'nivel' | 'silencios') => void;
}

export interface SilenceAnalysisResult {
  meanVolumeDb: number | null;
  gainDb: number;
  params: { noiseDb: number; minDurationMs: number; paddingMs: number; gainDb: number };
  ranges: Array<{ startMs: number; endMs: number }>;
}

/**
 * Análisis de silencios reutilizable por detect_silence y auto_edit:
 * volumedetect (para nivel medio y ganancia de análisis) + silencedetect
 * con el preset y padding aplicado a los rangos.
 */
export async function analyzeSilences(
  options: SilenceAnalysisOptions,
): Promise<SilenceAnalysisResult> {
  const preset = SILENCE_PRESETS[options.presetName];
  if (!preset) throw new Error(`Preset de silencio desconocido: ${options.presetName}`);

  options.onProgress?.(0, 'nivel');
  const analysis = await options.runner.run({
    args: ['-vn', '-i', options.originalPath, '-af', 'volumedetect', '-f', 'null', '-'],
    logLevel: 'info',
    signal: options.signal,
    onSpawn: options.onSpawn,
  });
  options.onSpawn?.(null);
  if (options.signal?.aborted) throw new Error('Job cancelado.');
  const meanVolumeDb = parseMeanVolume(analysis.stderr);
  const gainDb = pickAnalysisGain(meanVolumeDb);

  const noiseDb = options.noiseDb ?? preset.noiseDb;
  const durationSeconds = (preset.minDurationMs / 1000).toFixed(2);
  const detector = `silencedetect=noise=${noiseDb}dB:d=${durationSeconds}`;
  // La ganancia se aplica SOLO al análisis: el original nunca se normaliza.
  const filter = gainDb > 0 ? `volume=${gainDb}dB,${detector}` : detector;

  options.onProgress?.(0, 'silencios');
  const detection = await options.runner.run({
    args: ['-vn', '-i', options.originalPath, '-af', filter, '-f', 'null', '-'],
    logLevel: 'info',
    durationMs: options.durationMs,
    signal: options.signal,
    onSpawn: options.onSpawn,
    onProgress: (fraction) => options.onProgress?.(fraction, 'silencios'),
  });
  options.onSpawn?.(null);
  if (options.signal?.aborted) throw new Error('Job cancelado.');

  const raw = parseSilenceOutput(detection.stderr, options.durationMs);
  const planned = planSilenceCuts(raw, {
    paddingMs: preset.paddingMs,
    sourceDurationMs: options.durationMs,
  });
  return {
    meanVolumeDb,
    gainDb,
    params: {
      noiseDb,
      minDurationMs: preset.minDurationMs,
      paddingMs: preset.paddingMs,
      gainDb,
    },
    ranges: planned.map((cut) => ({ startMs: cut.sourceInMs, endMs: cut.sourceOutMs })),
  };
}

interface DetectPayload {
  projectId?: string;
  preset?: SilencePreset;
  noiseDb?: number;
}

const parsePayload = (raw: string | null): DetectPayload => {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as DetectPayload;
  } catch {
    return {};
  }
};

/**
 * Job detect_silence: mide el nivel medio y busca silencios con
 * silencedetect. No toca la EDL: guarda una propuesta en
 * silence_detections que la persona usuaria aplica a mano.
 */
export function createDetectSilenceHandler(deps: DetectDeps): JobHandler {
  return async (ctx) => {
    const { config, projects, videos, silences, runner, logger } = deps;
    const payload = parsePayload(deps.jobsRepo.payload(ctx.job.id));

    const project = payload.projectId ? projects.byId(payload.projectId) : null;
    if (!project) throw new HttpError(404, 'El proyecto del job ya no existe.');

    const video = videos.byId(project.videoId);
    if (!video?.durationMs) throw new Error('El vídeo del proyecto no tiene duración conocida.');

    const relative = videos.originalPath(video.id);
    if (!relative) throw new Error('El vídeo no tiene ruta de original.');
    const originalPath = resolveSafePath(config.DATA_DIR, relative);

    const presetName = payload.preset ?? project.silencePreset;
    const result = await analyzeSilences({
      originalPath,
      durationMs: video.durationMs,
      presetName,
      runner,
      noiseDb: typeof payload.noiseDb === 'number' ? payload.noiseDb : undefined,
      signal: ctx.signal,
      onSpawn: ctx.registerProcess,
      onProgress: (fraction, stage) => {
        if (stage === 'nivel') return;
        ctx.progress(Math.round(15 + fraction * 82), 'silencios');
      },
    });

    const record = silences.insert({
      id: randomUUID(),
      projectId: project.id,
      jobId: ctx.job.id,
      preset: presetName,
      params: result.params,
      ranges: result.ranges,
      meanVolumeDb: result.meanVolumeDb,
    });

    ctx.progress(100, 'listo');
    logger.info(
      {
        projectId: project.id,
        detectionId: record.id,
        preset: presetName,
        ranges: result.ranges.length,
        gainDb: result.gainDb,
      },
      'silencios detectados',
    );
  };
}
