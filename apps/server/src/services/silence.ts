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
import type { FfmpegRunner } from './ffmpeg-runner.js';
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

interface DetectPayload {
  projectId?: string;
  preset?: SilencePreset;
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
 * Job `detect_silence`: mide el nivel medio y busca silencios con
 * `silencedetect`. No toca la EDL: guarda una propuesta en
 * `silence_detections` que la persona usuaria aplica a mano.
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
    const preset = SILENCE_PRESETS[presetName];
    if (!preset) throw new Error(`Preset de silencio desconocido: ${presetName}`);

    // --- 1. Nivel medio (para saber si hay que subir el análisis) -----------
    ctx.progress(2, 'nivel');
    const analysis = await runner.run({
      args: ['-vn', '-i', originalPath, '-af', 'volumedetect', '-f', 'null', '-'],
      logLevel: 'info',
      signal: ctx.signal,
      onSpawn: ctx.registerProcess,
    });
    ctx.registerProcess(null);
    const meanVolumeDb = parseMeanVolume(analysis.stderr);
    const gainDb = pickAnalysisGain(meanVolumeDb);
    if (ctx.signal.aborted) throw new Error('Job cancelado.');

    // --- 2. Silencios -------------------------------------------------------
    const durationSeconds = (preset.minDurationMs / 1000).toFixed(2);
    const detector = `silencedetect=noise=${preset.noiseDb}dB:d=${durationSeconds}`;
    // La ganancia se aplica SOLO al análisis: el original nunca se normaliza.
    const filter = gainDb > 0 ? `volume=${gainDb}dB,${detector}` : detector;

    ctx.progress(15, 'silencios');
    const detection = await runner.run({
      args: ['-vn', '-i', originalPath, '-af', filter, '-f', 'null', '-'],
      logLevel: 'info',
      durationMs: video.durationMs,
      signal: ctx.signal,
      onSpawn: ctx.registerProcess,
      onProgress: (fraction) => ctx.progress(Math.round(15 + fraction * 82), 'silencios'),
    });
    ctx.registerProcess(null);
    if (ctx.signal.aborted) throw new Error('Job cancelado.');

    const ranges = parseSilenceOutput(detection.stderr, video.durationMs);
    const planned = planSilenceCuts(ranges, {
      paddingMs: preset.paddingMs,
      sourceDurationMs: video.durationMs,
    });

    const record = silences.insert({
      id: randomUUID(),
      projectId: project.id,
      jobId: ctx.job.id,
      preset: presetName,
      params: {
        noiseDb: preset.noiseDb,
        minDurationMs: preset.minDurationMs,
        paddingMs: preset.paddingMs,
        gainDb,
      },
      ranges: planned.map((cut) => ({ startMs: cut.sourceInMs, endMs: cut.sourceOutMs })),
      meanVolumeDb,
    });

    ctx.progress(100, 'listo');
    logger.info(
      {
        projectId: project.id,
        detectionId: record.id,
        preset: presetName,
        ranges: planned.length,
        gainDb,
      },
      'silencios detectados',
    );
  };
}