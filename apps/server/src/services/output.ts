import { existsSync } from 'node:fs';
import type { Logger } from 'pino';
import {
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_SUBTITLE_STYLE,
  OutputSettingsSchema,
  type AdvancedOutputSettings,
  type AudioSettings,
  type OutputSettings,
  type SubtitleStyle,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { MediaRepo } from '../db/media.js';
import type { OutputSettingsRepo } from '../db/output-settings.js';
import type { ProjectsRepo } from '../db/projects.js';
import { HttpError } from '../http-error.js';
import { resolveSafePath } from '../media/paths.js';

interface OutputServiceDeps {
  config: Config;
  outputs: OutputSettingsRepo;
  projects: ProjectsRepo;
  logger: Logger;
  media?: MediaRepo;
}

export interface OutputPatch {
  subtitlesEnabled?: boolean;
  subtitleStyle?: SubtitleStyle;
  audio?: AudioSettings;
  advanced?: AdvancedOutputSettings;
}

/** Ajustes de salida por proyecto: subtítulos y cadena de audio. */
export class OutputService {
  constructor(private readonly deps: OutputServiceDeps) {}

  get(projectId: string): OutputSettings {
    this.requireProject(projectId);
    const stored = this.deps.outputs.get(projectId);
    if (!stored) {
      return {
        subtitlesEnabled: false,
        subtitleStyle: DEFAULT_SUBTITLE_STYLE,
        audio: DEFAULT_AUDIO_SETTINGS,
        advanced: DEFAULT_ADVANCED_OUTPUT_SETTINGS,
      };
    }
    return OutputSettingsSchema.parse(stored.settings);
  }

  update(projectId: string, patch: OutputPatch): OutputSettings {
    const current = this.get(projectId);
    const next = OutputSettingsSchema.parse({
      subtitlesEnabled: patch.subtitlesEnabled ?? current.subtitlesEnabled,
      subtitleStyle: patch.subtitleStyle ?? current.subtitleStyle,
      audio: patch.audio ?? current.audio,
      advanced: patch.advanced ?? current.advanced,
    });
    this.validateMusic(projectId, next.audio);
    this.validateWatermark(next.advanced);
    this.deps.outputs.save(projectId, next);
    return next;
  }

  validateWatermark(advanced: AdvancedOutputSettings): void {
    const watermark = advanced.watermark;
    if (!watermark) return;
    if (!this.deps.media) return;
    const asset = this.deps.media.byId(watermark.mediaId);
    if (!asset) throw new HttpError(422, 'La imagen de la marca de agua ya no existe.');
    if (asset.kind !== 'image') {
      throw new HttpError(400, 'La marca de agua debe ser una imagen de la biblioteca.');
    }
  }

  validateMusic(projectId: string, audio: AudioSettings): void {
    if (!audio.music) return;
    const prefix = `media/music/${projectId}/`;
    if (!audio.music.path.startsWith(prefix) || audio.music.path.includes('..')) {
      throw new HttpError(400, 'La música debe pertenecer a este proyecto.');
    }
    let absolute: string;
    try {
      absolute = resolveSafePath(this.deps.config.DATA_DIR, audio.music.path);
    } catch {
      throw new HttpError(400, 'Ruta de música inválida.');
    }
    if (!existsSync(absolute)) {
      throw new HttpError(422, 'El fichero de música ya no existe; vuelve a subirlo.');
    }
  }

  private requireProject(projectId: string): void {
    if (!this.deps.projects.byId(projectId)) throw new HttpError(404, 'Proyecto no encontrado.');
  }
}
