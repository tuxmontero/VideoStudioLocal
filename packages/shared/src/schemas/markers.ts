import { z } from 'zod';

export const MARKER_KINDS = ['retake', 'note', 'highlight'] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

export const MarkerSchema = z.object({
  id: z.string().min(1),
  videoId: z.string().min(1),
  kind: z.enum(MARKER_KINDS),
  timeMs: z.number().int().min(0),
  endMs: z.number().int().min(0).nullable(),
  note: z.string().nullable(),
  createdAt: z.number().int(),
});
export type Marker = z.infer<typeof MarkerSchema>;

export const CreateMarkerBodySchema = z
  .object({
    kind: z.enum(MARKER_KINDS).default('note'),
    timeMs: z.number().int().min(0),
    endMs: z.number().int().min(0).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .refine((body) => body.endMs === undefined || body.endMs === null || body.endMs > body.timeMs, {
    message: 'El final del marcador debe ser posterior al inicio.',
  });
export type CreateMarkerBody = z.infer<typeof CreateMarkerBodySchema>;

export const UpdateMarkerBodySchema = z
  .object({
    kind: z.enum(MARKER_KINDS).optional(),
    timeMs: z.number().int().min(0).optional(),
    endMs: z.number().int().min(0).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.kind !== undefined ||
      body.timeMs !== undefined ||
      body.endMs !== undefined ||
      body.note !== undefined,
    { message: 'Indica al menos un campo a cambiar.' },
  );
export type UpdateMarkerBody = z.infer<typeof UpdateMarkerBodySchema>;

export const MarkerListSchema = z.object({
  data: z.array(MarkerSchema),
  total: z.number().int().min(0),
});

export const CutFromMarkerBodySchema = z
  .object({
    sourceInMs: z.number().int().min(0).optional(),
    sourceOutMs: z.number().int().min(0).optional(),
  })
  .strict();
export type CutFromMarkerBody = z.infer<typeof CutFromMarkerBodySchema>;
