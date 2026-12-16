import { z } from 'zod';

export const MEDIA_KINDS = ['image', 'video'] as const;
export const MediaKindSchema = z.enum(MEDIA_KINDS);
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'] as const;
export const MEDIA_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm'] as const;
export const ALL_MEDIA_EXTENSIONS = [...IMAGE_EXTENSIONS, ...MEDIA_VIDEO_EXTENSIONS] as const;
export const MEDIA_MAX_BYTES = 200 * 1024 * 1024;

export const MediaAssetSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(MEDIA_KINDS),
  originalName: z.string().min(1),
  /** Ruta relativa dentro de /data: media/library/<id>/asset.<ext>. */
  path: z.string().min(1),
  thumbPath: z.string().min(1),
  mime: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationMs: z.number().int().min(0).nullable(),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().length(64),
  createdAt: z.number().int(),
});
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const MediaListSchema = z.object({
  data: z.array(MediaAssetSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
