import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  AutoEditConfigSchema,
  DEFAULT_AUTO_EDIT_CONFIG,
  type AutoEditConfig,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { AutomationsRepo } from '../db/automations.js';
import type { JobsRepo } from '../db/jobs.js';
import type { ProjectsRepo } from '../db/projects.js';
import type { SilencesRepo } from '../db/silences.js';
import type { TranscriptsRepo } from '../db/transcripts.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import { resolveSafePath } from '../media/paths.js';
import type { ExportsService } from './exports.js';
import type { FfmpegRunner } from './ffmpeg-runner.js';
import type { JobHandler } from './jobs.js';
import type { OutputService } from './output.js';
import type { ProjectService } from './projects.js';
import { analyzeSilences } from './silence.js';

interface AutomationServiceDeps {
  projects: ProjectsRepo;
  videos: VideosRepo;
  transcripts: TranscriptsRepo;
  automations: AutomationsRepo;
  outputs: OutputService;
  jobsRepo: JobsRepo;
  logger: Logger;
}

/** Receta de autoedición por proyecto y encolado del job auto_edit. */
export class AutomationService {
  constructor(private readonly deps: AutomationServiceDeps) {}

  private requireProject(projectId: string) {
    const project = this.deps.projects.byId(projectId);
    if (!project) throw new HttpError(404, 'Proyecto no encontrado.');
    return project;
  }

  getConfig(projectId: string): AutoEditConfig {
    this.requireProject(projectId);
    const stored = this.deps.automations.get(projectId);
    if (!stored) return { ...DEFAULT_AUTO_EDIT_CONFIG };
    const checked = AutoEditConfigSchema.safeParse(stored);
    return checked.success ? checked.data : { ...DEFAULT_AUTO_EDIT_CONFIG };
  }

  updateConfig(projectId: string, input: unknown): AutoEditConfig {
    this.requireProject(projectId);
    const config = AutoEditConfigSchema.parse(input);
    this.deps.automations.save(projectId, config);
    return config;
  }

  run(projectId: string): string {
    const project = this.requireProject(projectId);
    const config = this.getConfig(projectId);
    const video = this.deps.videos.byId(project.videoId);
    if (!video?.durationMs) throw new HttpError(422, 'El vídeo del proyecto no tiene duración.');
    const header = this.deps.transcripts.byVideo(video.id);
    const words = header ? this.deps.transcripts.words(video.id) : [];
    const settings = this.deps.outputs.get(projectId);
    const willHaveSubtitles = config.enableSubtitles || (config.exportAfter && settings.subtitlesEnabled);
    if (willHaveSubtitles && words.length === 0) {
      throw new HttpError(
        422,
        'Transcribe el vídeo antes de activar subtítulos en la autoedición (o desactiva esa opción).',
      );
    }
    const job = this.deps.jobsRepo.insert({
      id: randomUUID(),
      type: 'auto_edit',
      videoId: video.id,
      payloadJson: JSON.stringify({ projectId, config }),
    });
    this.deps.logger.info({ projectId, jobId: job.id, config }, 'autoedición encolada');
    return job.id;
  }
}

interface AutoEditHandlerDeps {
  config: Config;
  db: Db;
  projects: ProjectsRepo;
  videos: VideosRepo;
  transcripts: TranscriptsRepo;
  silences: SilencesRepo;
  projectService: ProjectService;
  outputs: OutputService;
  exportsService: ExportsService;
  jobsRepo: JobsRepo;
  ffmpeg: FfmpegRunner;
  logger: Logger;
}

interface AutoEditPayload {
  projectId?: string;
  config?: unknown;
}

/**
 * Job auto_edit: detecta silencios (FFmpeg), aplica los cortes propios y las
 * muletillas, activa subtítulos y opcionalmente encola el export. Cada mutación
 * de EDL queda en una versión restaurable; cancelar durante el análisis FFmpeg
 * no toca el proyecto.
 */
export function createAutoEditHandler(deps: AutoEditHandlerDeps): JobHandler {
  return async (ctx) => {
    const {
      config,
      projects,
      videos,
      transcripts,
      silences,
      projectService,
      outputs,
      exportsService,
      ffmpeg,
      logger,
    } = deps;
    let payload: AutoEditPayload = {};
    try {
      payload = JSON.parse(deps.jobsRepo.payload(ctx.job.id) ?? '{}') as AutoEditPayload;
    } catch {
      payload = {};
    }
    const projectId = payload.projectId;
    if (!projectId) throw new Error('El job auto_edit no tiene proyecto.');
    const editConfig = AutoEditConfigSchema.parse(payload.config ?? {});
    const project = projects.byId(projectId);
    if (!project) throw new HttpError(404, 'El proyecto del job ya no existe.');
    const video = videos.byId(project.videoId);
    if (!video?.durationMs) throw new Error('El vídeo del proyecto no tiene duración conocida.');
    const relative = videos.originalPath(video.id);
    if (!relative) throw new Error('El vídeo no tiene ruta de original.');
    const originalPath = resolveSafePath(config.DATA_DIR, relative);

    const initialWords = transcripts.byVideo(video.id) ? transcripts.words(video.id) : [];
    const currentSettings = outputs.get(projectId);
    if (
      (editConfig.enableSubtitles || (editConfig.exportAfter && currentSettings.subtitlesEnabled)) &&
      initialWords.length === 0
    ) {
      throw new Error(
        'Transcribe el vídeo antes de activar subtítulos en la autoedición (o desactiva esa opción).',
      );
    }

    ctx.progress(2, 'preparando');
    const summary = {
      silenceCuts: 0,
      fillerCuts: 0,
      subtitlesEnabled: false,
      exportId: null as string | null,
    };

    if (editConfig.removeSilences) {
      const analysis = await analyzeSilences({
        originalPath,
        durationMs: video.durationMs,
        presetName: editConfig.silencePreset,
        runner: ffmpeg,
        signal: ctx.signal,
        onSpawn: ctx.registerProcess,
        onProgress: (fraction, stage) => {
          if (stage === 'nivel') return;
          ctx.progress(Math.round(5 + fraction * 50), 'silencios');
        },
      });
      if (ctx.signal.aborted) throw new Error('Autoedición cancelada.');
      if (analysis.ranges.length > 0) {
        ctx.progress(56, 'aplicando');
        const detection = silences.insert({
          id: randomUUID(),
          projectId,
          jobId: ctx.job.id,
          preset: editConfig.silencePreset,
          params: analysis.params,
          ranges: analysis.ranges,
          meanVolumeDb: analysis.meanVolumeDb,
        });
        projectService.applySilence(projectId, detection.id, undefined, 'automatización: silencios');
        summary.silenceCuts = analysis.ranges.length;
      }
    }
    if (ctx.signal.aborted) throw new Error('Autoedición cancelada.');

    if (editConfig.removeFillers) {
      ctx.progress(62, 'muletillas');
      const header = transcripts.byVideo(video.id);
      const words = header ? transcripts.words(video.id) : [];
      if (words.some((word) => word.isFiller)) {
        try {
          const result = projectService.removeFillers(projectId, {
            label: 'automatización: muletillas',
          });
          summary.fillerCuts = result.created;
        } catch (error) {
          if (!(error instanceof HttpError && error.statusCode === 400)) throw error;
        }
      }
    }
    if (ctx.signal.aborted) throw new Error('Autoedición cancelada.');

    if (editConfig.enableSubtitles) {
      ctx.progress(76, 'subtítulos');
      if (!transcripts.byVideo(video.id)) {
        throw new Error('La transcripción ya no existe; no se pueden activar subtítulos.');
      }
      outputs.update(projectId, { subtitlesEnabled: true });
      summary.subtitlesEnabled = true;
    }

    if (editConfig.exportAfter) {
      ctx.progress(86, 'export');
      if (ctx.signal.aborted) throw new Error('Autoedición cancelada.');
      const created = exportsService.createQueued(projectId);
      summary.exportId = created.exportId;
    }

    ctx.progress(100, 'listo');
    logger.info({ projectId, jobId: ctx.job.id, ...summary }, 'autoedición terminada');
  };
}
