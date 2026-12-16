import { z } from 'zod';
import { ProjectDetailSchema } from './projects.js';

export const TranscriptWordSchema = z.object({
  idx: z.number().int().min(0),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  word: z.string().min(1),
  probability: z.number().min(0).max(1).nullable(),
  isFiller: z.boolean(),
});
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const TranscriptPhraseSchema = z.object({
  startIndex: z.number().int().min(0),
  endIndex: z.number().int().min(0),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  text: z.string(),
});

export const TranscriptSchema = z.object({
  id: z.string().min(1),
  videoId: z.string().min(1),
  language: z.string().min(1),
  model: z.string().min(1),
  durationMs: z.number().int().min(0),
  wordCount: z.number().int().min(0),
  text: z.string(),
  createdAt: z.number().int(),
  words: z.array(TranscriptWordSchema),
  phrases: z.array(TranscriptPhraseSchema),
});
export type Transcript = z.infer<typeof TranscriptSchema>;

export const UpdateTranscriptWordsBodySchema = z
  .object({
    words: z
      .array(
        z
          .object({
            idx: z.number().int().min(0),
            word: z.string().trim().min(1).max(120),
          })
          .strict(),
      )
      .min(1)
      .max(1000)
      .refine((items) => new Set(items.map((item) => item.idx)).size === items.length, {
        message: 'No repitas el mismo índice de palabra.',
      }),
  })
  .strict();
export type UpdateTranscriptWordsBody = z.infer<typeof UpdateTranscriptWordsBodySchema>;

export const TranscribeBodySchema = z
  .object({
    /** `es` por defecto; `auto` deja que el modelo lo detecte. */
    language: z.enum(['es', 'auto']).default('es'),
  })
  .strict();

export const CutFromTextBodySchema = z
  .object({
    startIndex: z.number().int().min(0),
    endIndex: z.number().int().min(0),
    paddingMs: z.number().int().min(0).max(500).default(80),
  })
  .strict();

export const CutFromFillersBodySchema = z
  .object({
    wordIndexes: z.array(z.number().int().min(0)).max(2000).optional(),
  })
  .strict();

export const CutBatchResponseSchema = z.object({
  project: ProjectDetailSchema,
  created: z.number().int().min(0),
  skipped: z.number().int().min(0),
});

/** Protocolo NDJSON del worker de transcripción. */
export const WhisperWordSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  word: z.string(),
  probability: z.number().min(0).max(1).nullable(),
});
export type WhisperWord = z.infer<typeof WhisperWordSchema>;

export const WhisperEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('progress'),
    progress: z.number().min(0).max(100),
    stage: z.string().optional(),
  }),
  z.object({
    type: z.literal('result'),
    language: z.string().min(1),
    model: z.string().min(1),
    durationMs: z.number().int().min(0),
    words: z.array(WhisperWordSchema),
  }),
  z.object({ type: z.literal('error'), error: z.string().min(1) }),
]);
export type WhisperEvent = z.infer<typeof WhisperEventSchema>;