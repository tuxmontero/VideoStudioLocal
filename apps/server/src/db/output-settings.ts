import type { OutputSettings } from '@videostudio/shared';
import type { Db } from './client.js';

interface OutputRow {
  project_id: string;
  subtitles_enabled: number;
  subtitle_style_json: string;
  audio_json: string;
  updated_at: number;
}

export interface OutputSettingsRepo {
  get(projectId: string): { settings: OutputSettings; updatedAt: number } | null;
  save(projectId: string, settings: OutputSettings): void;
}

export function createOutputSettingsRepo(db: Db): OutputSettingsRepo {
  return {
    get(projectId) {
      const row = db
        .prepare('SELECT * FROM project_output_settings WHERE project_id = ?')
        .get(projectId) as OutputRow | undefined;
      if (!row) return null;
      return {
        settings: {
          subtitlesEnabled: row.subtitles_enabled === 1,
          subtitleStyle: JSON.parse(row.subtitle_style_json) as OutputSettings['subtitleStyle'],
          audio: JSON.parse(row.audio_json) as OutputSettings['audio'],
        },
        updatedAt: row.updated_at,
      };
    },

    save(projectId, settings) {
      db.prepare(
        `INSERT INTO project_output_settings
           (project_id, subtitles_enabled, subtitle_style_json, audio_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           subtitles_enabled = excluded.subtitles_enabled,
           subtitle_style_json = excluded.subtitle_style_json,
           audio_json = excluded.audio_json,
           updated_at = excluded.updated_at`,
      ).run(
        projectId,
        settings.subtitlesEnabled ? 1 : 0,
        JSON.stringify(settings.subtitleStyle),
        JSON.stringify(settings.audio),
        Date.now(),
      );
    },
  };
}
