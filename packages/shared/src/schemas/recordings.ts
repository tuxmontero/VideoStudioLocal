import { z } from 'zod';
import { MARKER_KINDS, MarkerSchema } from './markers.js';
import { ProjectDetailSchema } from './projects.js';
import { VideoSchema } from './videos.js';

export const RecordingMarkerInputSchema = z
  .object({
    kind: z.enum(MARKER_KINDS).default('note'),
    timeMs: z.number().int().min(0),
    endMs: z.number().int().min(0).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .refine((marker) => marker.endMs === undefined || marker.endMs === null || marker.endMs > marker.timeMs, {
    message: 'El final del marcador debe ser posterior al inicio.',
  });
export type RecordingMarkerInput = z.infer<typeof RecordingMarkerInputSchema>;

export const CreateRecordingResponseSchema = z.object({
  id: z.string().min(1),
  maxBytes: z.number().int().positive(),
  chunkBytesMax: z.number().int().positive(),
});

export const FinishRecordingBodySchema = z
  .object({
    originalName: z.string().trim().min(1).max(200).optional(),
    markers: z.array(RecordingMarkerInputSchema).max(500).default([]),
    createProject: z.boolean().default(true),
    projectName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type FinishRecordingBody = z.infer<typeof FinishRecordingBodySchema>;

export const FinishRecordingResponseSchema = z.object({
  video: VideoSchema,
  project: ProjectDetailSchema.nullable(),
  markers: z.array(MarkerSchema),
  jobId: z.string().nullable(),
});
export type FinishRecordingResponse = z.infer<typeof FinishRecordingResponseSchema>;
