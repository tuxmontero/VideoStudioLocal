import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { annotateFillers } from '@videostudio/shared';
import type { JobsRepo } from '../db/jobs.js';
import type { TranscriptsRepo } from '../db/transcripts.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import type { JobHandler } from './jobs.js';
import type { WhisperClient } from './whisper-client.js';

interface TranscribeDeps {
  jobsRepo: JobsRepo;
  videos: VideosRepo;
  transcripts: TranscriptsRepo;
  client: WhisperClient;
  logger: Logger;
  /** Tras guardar, refresca overlays anclados a palabras (F4b). */
  onTranscriptSaved?: (videoId: string) => void;
}

interface TranscribePayload {
  videoId?: string;
  language?: string;
}

const parsePayload = (raw: string | null): TranscribePayload => {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as TranscribePayload;
  } catch {
    return {};
  }
};

/**
 * Job `transcribe`: pide la transcripción al worker y la guarda al final, en
 * una transacción. Si el job se cancela no queda nada a medias.
 */
export function createTranscribeHandler(deps: TranscribeDeps): JobHandler {
  return async (ctx) => {
    const payload = parsePayload(deps.jobsRepo.payload(ctx.job.id));
    const video = payload.videoId ? deps.videos.byId(payload.videoId) : null;
    if (!video) throw new HttpError(404, 'El vídeo del job ya no existe.');

    const relative = deps.videos.originalPath(video.id);
    if (!relative) throw new Error('El vídeo no tiene ruta de original.');

    ctx.progress(2, 'preparando');
    const result = await deps.client.transcribe({
      path: relative,
      language: payload.language ?? 'es',
      signal: ctx.signal,
      onProgress: (percent, stage) =>
        ctx.progress(5 + Math.round((Math.max(0, Math.min(100, percent)) / 100) * 90), stage),
    });
    if (ctx.signal.aborted) throw new Error('Job cancelado.');

    ctx.progress(96, 'guardando');
    // Las muletillas se marcan al guardar; quitarlas sigue siendo una acción explícita.
    const flags = annotateFillers(result.words.map((word) => word.word));
    const header = deps.transcripts.replace({
      id: randomUUID(),
      videoId: video.id,
      language: result.language,
      model: result.model,
      durationMs: result.durationMs || video.durationMs || 0,
      words: result.words.map((word, index) => ({ ...word, isFiller: flags[index] ?? false })),
    });

    try {
      deps.onTranscriptSaved?.(video.id);
    } catch (error) {
      deps.logger.warn({ videoId: video.id, error: String(error) }, 'no se refrescaron los overlays');
    }

    ctx.progress(100, 'listo');
    deps.logger.info(
      {
        videoId: video.id,
        transcriptId: header.id,
        words: header.wordCount,
        language: header.language,
        model: header.model,
      },
      'transcripción guardada',
    );
  };
}