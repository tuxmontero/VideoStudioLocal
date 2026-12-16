import { z } from 'zod';
import { AudioSettingsSchema } from '../audio/settings.js';
import { AdvancedOutputSettingsSchema, DEFAULT_ADVANCED_OUTPUT_SETTINGS } from './advanced-output.js';
import { SubtitleStyleSchema } from './subtitles.js';
import { ProjectDetailSchema } from './projects.js';

export const EXPORT_FORMATS = ['h264'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const OutputSettingsSchema = z
  .object({
    subtitlesEnabled: z.boolean(),
    subtitleStyle: SubtitleStyleSchema,
    audio: AudioSettingsSchema,
    advanced: AdvancedOutputSettingsSchema.default(DEFAULT_ADVANCED_OUTPUT_SETTINGS),
  })
  .strict();
export type OutputSettings = z.infer<typeof OutputSettingsSchema>;

export const UpdateOutputBodySchema = z
  .object({
    subtitlesEnabled: z.boolean().optional(),
    subtitleStyle: SubtitleStyleSchema.optional(),
    audio: AudioSettingsSchema.optional(),
    advanced: AdvancedOutputSettingsSchema.optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.subtitlesEnabled !== undefined ||
      body.subtitleStyle !== undefined ||
      body.audio !== undefined ||
      body.advanced !== undefined,
    { message: 'Indica al menos un ajuste a cambiar.' },
  );

export const EXPORT_STATUSES = [
  'queued',
  'running',
  'paused',
  'done',
  'error',
  'cancelled',
  'interrupted',
] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

export const ExportSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  jobId: z.string().nullable(),
  status: z.enum(EXPORT_STATUSES),
  progress: z.number().min(0).max(100),
  stage: z.string().nullable(),
  encoder: z.string().nullable(),
  lane: z.string().nullable(),
  filePath: z.string().nullable(),
  /** URL de solo lectura para abrir/descargar. */
  fileUrl: z.string().nullable(),
  sizeBytes: z.number().int().min(0).nullable(),
  durationMs: z.number().int().min(0).nullable(),
  error: z.string().nullable(),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  finishedAt: z.number().int().nullable(),
});
export type ExportRecord = z.infer<typeof ExportSchema>;

export const ExportListSchema = z.object({
  data: z.array(ExportSchema),
  total: z.number().int().min(0),
});

export const CreateExportBodySchema = z
  .object({
    format: z.enum(EXPORT_FORMATS).default('h264'),
  })
  .strict();

export const CreateExportResponseSchema = z.object({
  exportId: z.string().min(1),
  jobId: z.string().min(1),
  status: z.literal('queued'),
});

export const MusicUploadResponseSchema = z.object({
  settings: OutputSettingsSchema,
  project: ProjectDetailSchema,
});
