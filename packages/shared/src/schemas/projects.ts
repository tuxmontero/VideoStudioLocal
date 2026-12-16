import { z } from 'zod';
import { SILENCE_PRESET_NAMES } from '../edl/silence.js';
import { CUT_REASONS } from '../edl/timeline.js';
import { VideoSchema } from './videos.js';
import { OverlaySchema } from './overlays.js';

export const CutReasonSchema = z.enum(CUT_REASONS);
export const SilencePresetSchema = z.enum(SILENCE_PRESET_NAMES);

export const EdlCutSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  sourceInMs: z.number().int().min(0),
  sourceOutMs: z.number().int().min(0),
  enabled: z.boolean(),
  reason: CutReasonSchema,
  /** Parámetros de la detección o del corte manual, sin tipar. */
  payload: z.unknown().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type EdlCutRecord = z.infer<typeof EdlCutSchema>;

export const TimelineSegmentSchema = z.object({
  sourceInMs: z.number().int().min(0),
  sourceOutMs: z.number().int().min(0),
  outputInMs: z.number().int().min(0),
  outputOutMs: z.number().int().min(0),
});

export const TimelineSchema = z.object({
  segments: z.array(TimelineSegmentSchema),
  sourceDurationMs: z.number().int().min(0),
  outputDurationMs: z.number().int().min(0),
  removedMs: z.number().int().min(0),
});

export const ProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  videoId: z.string().min(1),
  silencePreset: SilencePresetSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Project = z.infer<typeof ProjectSchema>;

/** Fila de la lista: lo justo para no traer todos los cortes. */
export const ProjectSummarySchema = ProjectSchema.extend({
  originalName: z.string(),
  thumbnailPath: z.string().nullable(),
  sourceDurationMs: z.number().int().min(0),
  outputDurationMs: z.number().int().min(0),
  cutCount: z.number().int().min(0),
  activeCutCount: z.number().int().min(0),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const ProjectDetailSchema = ProjectSchema.extend({
  video: VideoSchema,
  cuts: z.array(EdlCutSchema),
  overlays: z.array(OverlaySchema).default([]),
  timeline: TimelineSchema,
});
export type ProjectDetail = z.infer<typeof ProjectDetailSchema>;

export const ProjectListSchema = z.object({
  data: z.array(ProjectSummarySchema),
  total: z.number().int().min(0),
});

export const CreateProjectBodySchema = z
  .object({
    videoId: z.string().min(1),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const UpdateProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    silencePreset: SilencePresetSchema.optional(),
  })
  .strict()
  .refine((body) => body.name !== undefined || body.silencePreset !== undefined, {
    message: 'Indica al menos un campo a cambiar.',
  });

export const CreateCutBodySchema = z
  .object({
    sourceInMs: z.number().int().min(0),
    sourceOutMs: z.number().int().min(0),
    reason: CutReasonSchema.default('manual'),
    enabled: z.boolean().default(true),
  })
  .strict();

export const UpdateCutBodySchema = z
  .object({
    sourceInMs: z.number().int().min(0).optional(),
    sourceOutMs: z.number().int().min(0).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.sourceInMs !== undefined || body.sourceOutMs !== undefined || body.enabled !== undefined,
    { message: 'Indica al menos un campo a cambiar.' },
  );

export const BulkToggleCutsBodySchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(500),
    enabled: z.boolean(),
  })
  .strict();

export const SilenceRangeSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
});
export type SilenceRangeRecord = z.infer<typeof SilenceRangeSchema>;

export const SilenceParamsSchema = z.object({
  noiseDb: z.number(),
  minDurationMs: z.number().int().min(0),
  paddingMs: z.number().int().min(0),
  /** Ganancia aplicada solo al análisis (grabaciones muy bajas). */
  gainDb: z.number().min(0),
});

export const SilenceDetectionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  jobId: z.string().nullable(),
  preset: SilencePresetSchema,
  params: SilenceParamsSchema,
  ranges: z.array(SilenceRangeSchema),
  meanVolumeDb: z.number().nullable(),
  appliedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
});
export type SilenceDetection = z.infer<typeof SilenceDetectionSchema>;

export const SilenceDetectBodySchema = z
  .object({
    preset: SilencePresetSchema.optional(),
    /** Umbral en dBFS (p. ej. -20 con ruido de fondo); sustituye al del preset. */
    noiseDb: z.number().min(-60).max(-5).optional(),
  })
  .strict();

export const SilenceApplyBodySchema = z
  .object({
    /** Índices de `ranges` a convertir en cortes; sin esto, todos. */
    rangeIndexes: z.array(z.number().int().min(0)).max(500).optional(),
  })
  .strict();

export const ProjectVersionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  parentId: z.string().nullable(),
  label: z.string().nullable(),
  cutCount: z.number().int().min(0),
  overlayCount: z.number().int().min(0).default(0),
  createdAt: z.number().int(),
});
export type ProjectVersion = z.infer<typeof ProjectVersionSchema>;

export const ProjectVersionListSchema = z.object({
  data: z.array(ProjectVersionSchema),
  total: z.number().int().min(0),
});