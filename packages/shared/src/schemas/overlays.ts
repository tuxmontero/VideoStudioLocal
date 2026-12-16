import { z } from 'zod';
import { MediaAssetSchema } from './media.js';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hexadecimal #rrggbb');
const unit = z.number().min(0).max(1);

export const OVERLAY_KINDS = ['image', 'video', 'annotation'] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];

export const OVERLAY_LAYOUTS = [
  'fullscreen',
  'pip',
  'split_top',
  'split_bottom',
  'free',
] as const;
export type OverlayLayout = (typeof OVERLAY_LAYOUTS)[number];

export const OVERLAY_ANIMATIONS = ['none', 'fade', 'slide_up', 'pop'] as const;
export type OverlayAnimation = (typeof OVERLAY_ANIMATIONS)[number];

export const OVERLAY_CORNERS = ['tl', 'tr', 'bl', 'br'] as const;
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number];

export const ANNOTATION_SHAPES = [
  'arrow',
  'circle',
  'rectangle',
  'underline',
  'highlight',
] as const;
export type AnnotationShape = (typeof ANNOTATION_SHAPES)[number];

export const OverlayRectSchema = z
  .object({
    x: unit,
    y: unit,
    width: z.number().min(0.01).max(1),
    height: z.number().min(0.01).max(1),
  })
  .strict()
  .refine((rect) => rect.x + rect.width <= 1.0001 && rect.y + rect.height <= 1.0001, {
    message: 'El rectángulo se sale del fotograma.',
  });
export type OverlayRect = z.infer<typeof OverlayRectSchema>;

export const MediaOverlayConfigSchema = z
  .object({
    layout: z.enum(OVERLAY_LAYOUTS),
    rect: OverlayRectSchema.nullable(),
    corner: z.enum(OVERLAY_CORNERS).nullable(),
    opacity: unit,
    animation: z.enum(OVERLAY_ANIMATIONS),
    animationMs: z.number().int().min(0).max(2000),
    loop: z.boolean(),
    zIndex: z.number().int().min(0).max(100),
  })
  .strict();
export type MediaOverlayConfig = z.infer<typeof MediaOverlayConfigSchema>;

export const AnnotationGeometrySchema = z
  .object({
    x1: unit,
    y1: unit,
    x2: unit,
    y2: unit,
  })
  .strict()
  .refine((g) => g.x1 !== g.x2 || g.y1 !== g.y2, {
    message: 'La anotación necesita dos puntos distintos.',
  });
export type AnnotationGeometry = z.infer<typeof AnnotationGeometrySchema>;

export const AnnotationConfigSchema = z
  .object({
    shape: z.enum(ANNOTATION_SHAPES),
    geometry: AnnotationGeometrySchema,
    color: hexColor,
    strokeWidth: z.number().min(1).max(40),
    fillOpacity: unit,
    animation: z.enum(OVERLAY_ANIMATIONS),
    animationMs: z.number().int().min(0).max(2000),
    zIndex: z.number().int().min(0).max(100),
  })
  .strict();
export type AnnotationConfig = z.infer<typeof AnnotationConfigSchema>;

export const DEFAULT_MEDIA_OVERLAY_CONFIG: MediaOverlayConfig = {
  layout: 'pip',
  rect: null,
  corner: 'tr',
  opacity: 1,
  animation: 'fade',
  animationMs: 300,
  loop: false,
  zIndex: 10,
};

export const DEFAULT_ANNOTATION_CONFIG: AnnotationConfig = {
  shape: 'arrow',
  geometry: { x1: 0.2, y1: 0.35, x2: 0.55, y2: 0.25 },
  color: '#f97316',
  strokeWidth: 10,
  fillOpacity: 0.25,
  animation: 'fade',
  animationMs: 250,
  zIndex: 30,
};

export const OverlayAnchorInputSchema = z
  .union([
    z
      .object({
        anchorKind: z.literal('time'),
        sourceStartMs: z.number().int().min(0),
        sourceEndMs: z.number().int().min(0),
      })
      .strict(),
    z
      .object({
        anchorKind: z.literal('words'),
        wordStartIdx: z.number().int().min(0),
        wordEndIdx: z.number().int().min(0),
      })
      .strict(),
  ])
  .superRefine((anchor, ctx) => {
    if (anchor.anchorKind === 'time' && anchor.sourceEndMs <= anchor.sourceStartMs) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'El overlay debe durar algo.' });
    }
    if (anchor.anchorKind === 'words' && anchor.wordEndIdx < anchor.wordStartIdx) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'La palabra final no puede ser anterior a la inicial.',
      });
    }
  });
export type OverlayAnchorInput = z.infer<typeof OverlayAnchorInputSchema>;

const mediaOverlayBody = z
  .object({
    kind: z.enum(['image', 'video']),
    mediaId: z.string().min(1),
    label: z.string().trim().max(80).nullable().optional(),
    anchor: OverlayAnchorInputSchema,
    config: MediaOverlayConfigSchema,
  })
  .strict();

const annotationOverlayBody = z
  .object({
    kind: z.literal('annotation'),
    label: z.string().trim().max(80).nullable().optional(),
    anchor: OverlayAnchorInputSchema,
    config: AnnotationConfigSchema,
  })
  .strict();

export const CreateOverlayBodySchema = z.discriminatedUnion('kind', [
  mediaOverlayBody,
  annotationOverlayBody,
]);
export type CreateOverlayBody = z.infer<typeof CreateOverlayBodySchema>;

export const UpdateOverlayBodySchema = z
  .object({
    mediaId: z.string().min(1).optional(),
    label: z.string().trim().max(80).nullable().optional(),
    anchor: OverlayAnchorInputSchema.optional(),
    config: z.union([MediaOverlayConfigSchema, AnnotationConfigSchema]).optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.mediaId !== undefined ||
      body.label !== undefined ||
      body.anchor !== undefined ||
      body.config !== undefined,
    { message: 'Indica al menos un campo a cambiar.' },
  );
export type UpdateOverlayBody = z.infer<typeof UpdateOverlayBodySchema>;

export const OverlaySchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  kind: z.enum(OVERLAY_KINDS),
  mediaId: z.string().nullable(),
  media: MediaAssetSchema.nullable().default(null),
  label: z.string().nullable(),
  anchorKind: z.enum(['words', 'time']),
  wordStartIdx: z.number().int().min(0).nullable(),
  wordEndIdx: z.number().int().min(0).nullable(),
  sourceStartMs: z.number().int().min(0),
  sourceEndMs: z.number().int().min(0),
  config: z.union([MediaOverlayConfigSchema, AnnotationConfigSchema]),
  orphaned: z.boolean(),
  orphanReason: z.enum(['anchor_cut', 'media_missing', 'anchor_missing']).nullable(),
  outputWindow: z
    .object({ startMs: z.number().int().min(0), endMs: z.number().int().min(0) })
    .nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type OverlayRecord = z.infer<typeof OverlaySchema>;

export const OverlayListSchema = z.object({
  data: z.array(OverlaySchema),
  total: z.number().int().min(0),
});
