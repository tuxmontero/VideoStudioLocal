import { z } from 'zod';

export const VIDEO_STATUSES = ['uploading', 'probing', 'ready', 'error'] as const;
export const VideoStatusSchema = z.enum(VIDEO_STATUSES);
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export const DERIVATIVE_KINDS = ['proxy', 'thumbnail', 'waveform'] as const;
export const DerivativeKindSchema = z.enum(DERIVATIVE_KINDS);
export type DerivativeKind = (typeof DERIVATIVE_KINDS)[number];

export const VideoDerivativeSchema = z.object({
  videoId: z.string().min(1),
  kind: DerivativeKindSchema,
  /** Ruta relativa a DATA_DIR, por ejemplo `proxies/<id>/proxy-720.mp4`. */
  path: z.string().min(1),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  sizeBytes: z.number().int().nullable(),
  createdAt: z.number().int(),
});
export type VideoDerivative = z.infer<typeof VideoDerivativeSchema>;

export const VideoSchema = z.object({
  id: z.string().min(1),
  originalName: z.string().min(1),
  sha256: z.string().length(64),
  sizeBytes: z.number().int().min(0),
  durationMs: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  fps: z.number().nullable(),
  videoCodec: z.string().nullable(),
  audioCodec: z.string().nullable(),
  rotation: z.number().int(),
  status: VideoStatusSchema,
  createdAt: z.number().int(),
  derivatives: z.array(VideoDerivativeSchema),
});
export type Video = z.infer<typeof VideoSchema>;

export const VideoListSchema = z.object({
  data: z.array(VideoSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});

export const TranscribeResponseSchema = z.object({
  jobId: z.string().min(1),
  status: z.literal('queued'),
});

export const PrepareVideoResponseSchema = z.object({
  jobId: z.string().min(1),
  status: z.literal('queued'),
});

export const DeleteVideoBodySchema = z
  .object({
    confirm: z.literal(true),
    /** Sin esto el original se conserva; solo se borran los derivados. */
    purgeOriginal: z.boolean().default(false),
  })
  .strict();
export type DeleteVideoBody = z.infer<typeof DeleteVideoBodySchema>;