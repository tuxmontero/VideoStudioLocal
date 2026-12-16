import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { Config } from '../config.js';
import type { VideosRepo } from '../db/videos.js';
import type { MediaProbeFn } from '../media/ffprobe.js';
import {
  PROXY_FILE,
  THUMBNAIL_FILE,
  WAVEFORM_FILE,
  derivativeRelativePath,
  resolveSafePath,
} from '../media/paths.js';
import type { FfmpegRunner } from './ffmpeg-runner.js';
import { requireLane, type JobHandler } from './jobs.js';

interface PrepareDeps {
  config: Config;
  repo: VideosRepo;
  probe: MediaProbeFn;
  runner: FfmpegRunner;
  logger: Logger;
}

/**
 * Job `prepare_video`: proxy 720p (carril decidido por el planificador),
 * miniatura y waveform. Es regenerable: si se repite, se sobrescribe.
 */
export function createPrepareVideoHandler(deps: PrepareDeps): JobHandler {
  return async (ctx) => {
    const { config, repo, probe, runner, logger } = deps;
    const videoId = ctx.job.videoId;
    if (!videoId) throw new Error('El job no tiene vídeo asociado.');
    // Este trabajo codifica vídeo: sin carril no hay nada que hacer.
    const decision = requireLane(ctx);

    const video = repo.byId(videoId);
    if (!video) throw new Error(`El vídeo ${videoId} ya no existe.`);

    const relative = repo.originalPath(videoId);
    if (!relative) throw new Error(`El vídeo ${videoId} no tiene ruta de original.`);
    const originalPath = resolveSafePath(config.DATA_DIR, relative);

    const outputDir = join(config.DATA_DIR, 'proxies', videoId);
    await mkdir(outputDir, { recursive: true });

    const proxyPath = join(outputDir, PROXY_FILE);
    const thumbnailPath = join(outputDir, THUMBNAIL_FILE);
    const waveformPath = join(outputDir, WAVEFORM_FILE);

    const abortIfNeeded = (): void => {
      if (ctx.signal.aborted) throw new Error('Job cancelado.');
    };

    try {
      // --- 1. Proxy (75 %) ------------------------------------------------
      abortIfNeeded();
      ctx.progress(1, 'proxy');
      await runner.run({
        args: [
          ...decision.globalArgs,
          '-i',
          originalPath,
          ...decision.videoArgs,
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          '-y',
          proxyPath,
        ],
        durationMs: video.durationMs,
        signal: ctx.signal,
        onProgress: (fraction) => ctx.progress(Math.max(1, Math.round(fraction * 75)), 'proxy'),
      });
      abortIfNeeded();

      const proxyProbe = await probe(proxyPath);
      repo.upsertDerivative({
        videoId,
        kind: 'proxy',
        path: derivativeRelativePath(videoId, PROXY_FILE),
        width: proxyProbe.width,
        height: proxyProbe.height,
        sizeBytes: (await stat(proxyPath)).size,
      });

      // --- 2. Miniatura (10 %) --------------------------------------------
      ctx.progress(76, 'miniatura');
      const seekMs = video.durationMs ? Math.min(1000, Math.round(video.durationMs * 0.1)) : 0;
      await runner.run({
        args: [
          '-ss',
          (seekMs / 1000).toFixed(3),
          '-i',
          originalPath,
          '-frames:v',
          '1',
          '-q:v',
          '3',
          '-y',
          thumbnailPath,
        ],
        signal: ctx.signal,
      });
      abortIfNeeded();

      const thumbProbe = await probe(thumbnailPath);
      repo.upsertDerivative({
        videoId,
        kind: 'thumbnail',
        path: derivativeRelativePath(videoId, THUMBNAIL_FILE),
        width: thumbProbe.width,
        height: thumbProbe.height,
        sizeBytes: (await stat(thumbnailPath)).size,
      });

      // --- 3. Waveform (15 %) ---------------------------------------------
      ctx.progress(86, 'waveform');
      await runner.run({
        args: [
          '-i',
          originalPath,
          '-filter_complex',
          'showwavespic=s=1600x240:colors=white',
          '-frames:v',
          '1',
          '-y',
          waveformPath,
        ],
        durationMs: video.durationMs,
        signal: ctx.signal,
        onProgress: (fraction) => ctx.progress(Math.round(86 + fraction * 13), 'waveform'),
      });
      abortIfNeeded();

      repo.upsertDerivative({
        videoId,
        kind: 'waveform',
        path: derivativeRelativePath(videoId, WAVEFORM_FILE),
        width: 1600,
        height: 240,
        sizeBytes: (await stat(waveformPath)).size,
      });

      ctx.progress(100, 'listo');
      logger.info({ videoId, lane: decision.lane }, 'derivados generados');
    } catch (error) {
      // No dejamos ficheros a medias: se regeneran la próxima vez.
      await Promise.all(
        [proxyPath, thumbnailPath, waveformPath].map((path) =>
          rm(path, { force: true }).catch(() => undefined),
        ),
      );
      throw error;
    }
  };
}