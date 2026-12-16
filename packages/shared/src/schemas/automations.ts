import { z } from 'zod';
import { SILENCE_PRESET_NAMES } from '../edl/silence.js';

export const AutoEditConfigSchema = z
  .object({
    removeSilences: z.boolean(),
    silencePreset: z.enum(SILENCE_PRESET_NAMES),
    removeFillers: z.boolean(),
    enableSubtitles: z.boolean(),
    exportAfter: z.boolean(),
  })
  .strict();
export type AutoEditConfig = z.infer<typeof AutoEditConfigSchema>;

export const DEFAULT_AUTO_EDIT_CONFIG: AutoEditConfig = {
  removeSilences: true,
  silencePreset: 'normal',
  removeFillers: true,
  enableSubtitles: true,
  exportAfter: false,
};

export const AutoEditStateSchema = z.object({
  config: AutoEditConfigSchema,
});

export const RunAutoEditResponseSchema = z.object({
  jobId: z.string().min(1),
});

export const WatchSettingsSchema = z
  .object({
    enabled: z.boolean(),
    createProject: z.boolean(),
    prepare: z.boolean(),
  })
  .strict();
export type WatchSettings = z.infer<typeof WatchSettingsSchema>;

export const DEFAULT_WATCH_SETTINGS: WatchSettings = {
  enabled: false,
  createProject: true,
  prepare: true,
};

export const WatchImportSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  mtimeMs: z.number().int().min(0),
  sizeBytes: z.number().int().min(0),
  videoId: z.string().nullable(),
  status: z.enum(['ingested', 'duplicate', 'error']),
  error: z.string().nullable(),
  createdAt: z.number().int(),
});
export type WatchImport = z.infer<typeof WatchImportSchema>;

export const WatchImportListSchema = z.object({
  data: z.array(WatchImportSchema),
  total: z.number().int().min(0),
});

export const WatchStateSchema = z.object({
  settings: WatchSettingsSchema,
  watchDir: z.string().min(1),
  imports: z.array(WatchImportSchema),
});
export type WatchState = z.infer<typeof WatchStateSchema>;
