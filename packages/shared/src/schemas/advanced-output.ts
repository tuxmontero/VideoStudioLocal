import { z } from 'zod';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hexadecimal #rrggbb');

export const WatermarkSettingsSchema = z
  .object({
    mediaId: z.string().min(1),
    corner: z.enum(['tl', 'tr', 'bl', 'br']),
    /** Ancho relativo al fotograma (0.05–0.5). */
    widthRatio: z.number().min(0.05).max(0.5),
    opacity: z.number().min(0).max(1),
    marginPx: z.number().int().min(0).max(200),
  })
  .strict();
export type WatermarkSettings = z.infer<typeof WatermarkSettingsSchema>;

export const ProgressBarSettingsSchema = z
  .object({
    color: hexColor,
    heightPx: z.number().int().min(4).max(24),
    position: z.enum(['top', 'bottom']),
    marginPx: z.number().int().min(0).max(100),
  })
  .strict();
export type ProgressBarSettings = z.infer<typeof ProgressBarSettingsSchema>;

export const HookCardSettingsSchema = z
  .object({
    text: z.string().trim().min(1).max(300),
    durationMs: z.number().int().min(500).max(10000),
    position: z.enum(['top', 'center', 'bottom']),
    fontSize: z.number().int().min(36).max(140),
    color: hexColor,
    backgroundColor: hexColor.nullable(),
    backgroundOpacity: z.number().min(0).max(1),
    animation: z.enum(['none', 'fade', 'pop', 'slide']),
    uppercase: z.boolean(),
  })
  .strict();
export type HookCardSettings = z.infer<typeof HookCardSettingsSchema>;

export const AdvancedOutputSettingsSchema = z
  .object({
    transition: z
      .object({
        type: z.enum(['none', 'fade']),
        durationMs: z.number().int().min(100).max(1000),
      })
      .strict(),
    watermark: WatermarkSettingsSchema.nullable(),
    progressBar: ProgressBarSettingsSchema.nullable(),
    hookCard: HookCardSettingsSchema.nullable(),
  })
  .strict();
export type AdvancedOutputSettings = z.infer<typeof AdvancedOutputSettingsSchema>;

export const DEFAULT_HOOK_CARD_SETTINGS: HookCardSettings = {
  text: '',
  durationMs: 2500,
  position: 'center',
  fontSize: 76,
  color: '#ffffff',
  backgroundColor: '#09090b',
  backgroundOpacity: 0.72,
  animation: 'pop',
  uppercase: false,
};

export const DEFAULT_ADVANCED_OUTPUT_SETTINGS: AdvancedOutputSettings = {
  transition: { type: 'none', durationMs: 300 },
  watermark: null,
  progressBar: null,
  hookCard: null,
};
