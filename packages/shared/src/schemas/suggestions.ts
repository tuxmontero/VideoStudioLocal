import { z } from 'zod';
import { AIProviderTypeSchema } from './ai.js';
import { AnnotationConfigSchema, MediaOverlayConfigSchema } from './overlays.js';
import { ProjectDetailSchema } from './projects.js';

export const SUGGESTION_TYPES = ['cuts', 'hook', 'clips', 'translation', 'overlays'] as const;
export type SuggestionType = (typeof SUGGESTION_TYPES)[number];

export const SUGGESTION_STATUSES = ['proposed', 'applied', 'rejected'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

const confidence = z.number().min(0).max(1);

export const SuggestedCutSchema = z
  .object({
    sourceInMs: z.number().int().min(0),
    sourceOutMs: z.number().int().min(0),
    title: z.string().min(1).max(120),
    reason: z.string().max(400),
    confidence,
  })
  .strict()
  .refine((cut) => cut.sourceOutMs > cut.sourceInMs, {
    message: 'El corte termina antes de empezar.',
  });
export type SuggestedCut = z.infer<typeof SuggestedCutSchema>;

export const CutsSuggestionPayloadSchema = z
  .object({ cuts: z.array(SuggestedCutSchema).min(1).max(20) })
  .strict()
  .superRefine((payload, ctx) => {
    const sorted = [...payload.cuts].sort((a, b) => a.sourceInMs - b.sourceInMs);
    for (let i = 1; i < sorted.length; i += 1) {
      const previous = sorted[i - 1];
      const current = sorted[i];
      if (previous && current && current.sourceInMs < previous.sourceOutMs) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Los cortes propuestos se solapan.' });
        break;
      }
    }
  });
export type CutsSuggestionPayload = z.infer<typeof CutsSuggestionPayloadSchema>;

export const SuggestedClipSchema = z
  .object({
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(0),
    title: z.string().min(1).max(120),
    hook: z.string().max(300),
    reason: z.string().max(400),
    confidence,
  })
  .strict()
  .refine((clip) => clip.endMs > clip.startMs, { message: 'El clip termina antes de empezar.' });
export type SuggestedClip = z.infer<typeof SuggestedClipSchema>;

export const ClipsSuggestionPayloadSchema = z
  .object({ clips: z.array(SuggestedClipSchema).min(1).max(10) })
  .strict();

export const HookSuggestionPayloadSchema = z
  .object({
    hooks: z
      .array(
        z
          .object({
            text: z.string().min(1).max(500),
            style: z.string().max(60),
          })
          .strict(),
      )
      .min(1)
      .max(5),
    closing: z.string().max(500).nullable(),
  })
  .strict();

export const TranslationParagraphSchema = z
  .object({
    startMs: z.number().int().min(0).nullable(),
    endMs: z.number().int().min(0).nullable(),
    text: z.string().min(1).max(2000),
  })
  .strict()
  .refine((paragraph) => paragraph.startMs === null || paragraph.endMs === null || paragraph.endMs > paragraph.startMs, {
    message: 'Párrafo con rango invertido.',
  });

export const TranslationSuggestionPayloadSchema = z
  .object({
    language: z.string().min(1).max(40),
    text: z.string().min(1).max(100000),
    paragraphs: z.array(TranslationParagraphSchema).max(500),
  })
  .strict();

const SuggestedMediaOverlaySchema = z
  .object({
    kind: z.enum(['image', 'video']),
    mediaId: z.string().min(1),
    label: z.string().trim().max(80).nullable().optional(),
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(0),
    config: MediaOverlayConfigSchema,
  })
  .strict();

const SuggestedAnnotationSchema = z
  .object({
    kind: z.literal('annotation'),
    /** El modelo suele devolver mediaId:null para anotaciones; se acepta y se ignora. */
    mediaId: z.string().min(1).nullable().optional(),
    label: z.string().trim().max(80).nullable().optional(),
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(0),
    config: AnnotationConfigSchema,
  })
  .strict();

export const SuggestedOverlaySchema = z.union([
  SuggestedMediaOverlaySchema,
  SuggestedAnnotationSchema,
]);
export type SuggestedOverlay = z.infer<typeof SuggestedOverlaySchema>;

export const OverlaysSuggestionPayloadSchema = z
  .object({ overlays: z.array(SuggestedOverlaySchema).min(1).max(10) })
  .strict()
  .superRefine((payload, ctx) => {
    for (const overlay of payload.overlays) {
      if (overlay.endMs <= overlay.startMs) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Un overlay termina antes de empezar.' });
        break;
      }
    }
  });

export const SuggestionPayloadSchemas = {
  cuts: CutsSuggestionPayloadSchema,
  hook: HookSuggestionPayloadSchema,
  clips: ClipsSuggestionPayloadSchema,
  translation: TranslationSuggestionPayloadSchema,
  overlays: OverlaysSuggestionPayloadSchema,
} as const;

const suggestionBase = {
  id: z.string().min(1),
  projectId: z.string().min(1),
  providerId: z.string().min(1).nullable(),
  providerName: z.string().nullable(),
  providerType: AIProviderTypeSchema.nullable(),
  model: z.string().nullable(),
  status: z.enum(SUGGESTION_STATUSES),
  meta: z.unknown().nullable(),
  instructions: z.string().nullable(),
  createdAt: z.number().int(),
  appliedAt: z.number().int().nullable(),
};

export const SuggestionSchema = z.discriminatedUnion('type', [
  z.object({ ...suggestionBase, type: z.literal('cuts'), payload: CutsSuggestionPayloadSchema }).strict(),
  z.object({ ...suggestionBase, type: z.literal('hook'), payload: HookSuggestionPayloadSchema }).strict(),
  z.object({ ...suggestionBase, type: z.literal('clips'), payload: ClipsSuggestionPayloadSchema }).strict(),
  z.object({ ...suggestionBase, type: z.literal('translation'), payload: TranslationSuggestionPayloadSchema }).strict(),
  z.object({ ...suggestionBase, type: z.literal('overlays'), payload: OverlaysSuggestionPayloadSchema }).strict(),
]);
export type Suggestion = z.infer<typeof SuggestionSchema>;

export const SuggestionListSchema = z.object({
  data: z.array(SuggestionSchema),
  total: z.number().int().min(0),
});

export const CreateSuggestionBodySchema = z
  .object({
    providerId: z.string().min(1),
    type: z.enum(SUGGESTION_TYPES),
    model: z.string().trim().min(1).max(120).optional(),
    instructions: z.string().trim().max(2000).optional(),
    language: z.string().trim().min(2).max(40).optional(),
    confirmInternet: z.boolean().default(false),
    rememberConsent: z.boolean().default(false),
  })
  .strict();
export type CreateSuggestionBody = z.infer<typeof CreateSuggestionBodySchema>;

export const ApplySuggestionBodySchema = z
  .object({
    indexes: z.array(z.number().int().min(0)).max(200).optional(),
  })
  .strict();
export type ApplySuggestionBody = z.infer<typeof ApplySuggestionBodySchema>;

export const SuggestionAppliedResponseSchema = z.object({
  suggestion: SuggestionSchema,
  project: ProjectDetailSchema.optional(),
});
