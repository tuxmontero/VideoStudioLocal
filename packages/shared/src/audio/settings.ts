import { z } from 'zod';

export const MusicAssetSchema = z
  .object({
    /** Ruta relativa dentro de /data: media/music/<projectId>/<uuid>.<ext>. */
    path: z.string().min(1).max(300),
    originalName: z.string().min(1).max(200),
  })
  .strict();
export type MusicAsset = z.infer<typeof MusicAssetSchema>;

export const AudioSettingsSchema = z
  .object({
    /** Reduce ruido de fondo con FFmpeg (afftdn). */
    denoise: z.boolean(),
    /** EQ suave + compresor para voz. */
    eqCompressor: z.boolean(),
    /** Loudness a -14 LUFS en dos pasadas (EBU R128). */
    normalize: z.boolean(),
    music: MusicAssetSchema.nullable(),
    musicVolumeDb: z.number().min(-60).max(6),
    ducking: z.boolean(),
    loop: z.boolean(),
  })
  .strict();
export type AudioSettings = z.infer<typeof AudioSettingsSchema>;

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  denoise: false,
  eqCompressor: true,
  normalize: true,
  music: null,
  musicVolumeDb: -18,
  ducking: true,
  loop: true,
};

export const MUSIC_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus'] as const;
