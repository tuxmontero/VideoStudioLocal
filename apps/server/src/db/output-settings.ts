import {
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  type OutputSettings,
} from '@videostudio/shared';
import type { Db } from './client.js';

interface OutputRow {
  project_id: string;
  subtitles_enabled: number;
  subtitle_style_json: string;
  audio_json: string;
  advanced_json: string | null;
  updated_at: number;
}

export interface OutputSettingsRepo {
  get(projectId: string): { settings: OutputSettings; updatedAt: number } | null;
  save(projectId: string, settings: OutputSettings): void;
  /** Proyectos que usan ese medio como marca de agua. */
  projectsUsingWatermark(mediaId: string): string[];
}

export function createOutputSettingsRepo(db: Db): OutputSettingsRepo {
  return {
    get(projectId) {
      const row = db
        .prepare('SELECT * FROM project_output_settings WHERE project_id = ?')
        .get(projectId) as OutputRow | undefined;
      if (!row) return null;
      let advanced = DEFAULT_ADVANCED_OUTPUT_SETTINGS;
      if (row.advanced_json) {
        try {
          advanced = JSON.parse(row.advanced_json) as OutputSettings['advanced'];
        } catch {
          advanced = DEFAULT_ADVANCED_OUTPUT_SETTINGS;
        }
      }
      return {
        settings: {
          subtitlesEnabled: row.subtitles_enabled === 1,
          subtitleStyle: JSON.parse(row.subtitle_style_json) as OutputSettings['subtitleStyle'],
          audio: JSON.parse(row.audio_json) as OutputSettings['audio'],
          advanced,
        },
        updatedAt: row.updated_at,
      };
    },

    save(projectId, settings) {
      db.prepare(
        `INSERT INTO project_output_settings
           (project_id, subtitles_enabled, subtitle_style_json, audio_json, advanced_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           subtitles_enabled = excluded.subtitles_enabled,
           subtitle_style_json = excluded.subtitle_style_json,
           audio_json = excluded.audio_json,
           advanced_json = excluded.advanced_json,
           updated_at = excluded.updated_at`,
      ).run(
        projectId,
        settings.subtitlesEnabled ? 1 : 0,
        JSON.stringify(settings.subtitleStyle),
        JSON.stringify(settings.audio),
        JSON.stringify(settings.advanced),
        Date.now(),
      );
    },

    projectsUsingWatermark(mediaId) {
      const rows = db
        .prepare('SELECT project_id, advanced_json FROM project_output_settings WHERE advanced_json IS NOT NULL')
        .all() as Array<{ project_id: string; advanced_json: string }>;
      const ids: string[] = [];
      for (const row of rows) {
        try {
          const advanced = JSON.parse(row.advanced_json) as {
            watermark?: { mediaId?: string } | null;
          };
          if (advanced.watermark?.mediaId === mediaId) ids.push(row.project_id);
        } catch {
          // fila corrupta: se ignora
        }
      }
      return ids;
    },
  };
}
