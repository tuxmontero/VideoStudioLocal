import { z } from 'zod';

export const SUBTITLE_FONT_FAMILIES = ['Inter', 'Liberation Sans', 'DejaVu Sans'] as const;
export const SUBTITLE_POSITIONS = ['top', 'center', 'bottom'] as const;
export const SUBTITLE_ANIMATIONS = [
  'word',
  'phrase',
  'none',
  'pop',
  'bounce',
  'karaoke',
] as const;

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hexadecimal #rrggbb');

export const SubtitleStyleSchema = z
  .object({
    fontFamily: z.enum(SUBTITLE_FONT_FAMILIES),
    fontSize: z.number().int().min(36).max(140),
    fontWeight: z.number().int().min(400).max(900),
    color: hexColor,
    highlightColor: hexColor,
    outlineColor: hexColor,
    outlineWidth: z.number().min(0).max(12),
    backgroundColor: hexColor.nullable(),
    backgroundOpacity: z.number().min(0).max(1),
    position: z.enum(SUBTITLE_POSITIONS),
    marginV: z.number().int().min(40).max(700),
    /** Máximo de palabras por subtítulo (el texto envuelve si no cabe). */
    maxWordsPerLine: z.number().int().min(1).max(8),
    maxChars: z.number().int().min(12).max(140),
    animation: z.enum(SUBTITLE_ANIMATIONS),
    uppercase: z.boolean(),
  })
  .strict();
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;

export const SUBTITLE_PRESET_NAMES = ['clasico', 'caja', 'impacto'] as const;
export type SubtitlePresetName = (typeof SUBTITLE_PRESET_NAMES)[number];

export const SUBTITLE_PRESETS: Record<
  SubtitlePresetName,
  { label: string; hint: string; style: SubtitleStyle }
> = {
  clasico: {
    label: 'Clásico',
    hint: 'Blanco grueso con contorno negro y palabra activa en amarillo',
    style: {
      fontFamily: 'Inter',
      fontSize: 72,
      fontWeight: 800,
      color: '#ffffff',
      highlightColor: '#facc15',
      outlineColor: '#000000',
      outlineWidth: 6,
      backgroundColor: null,
      backgroundOpacity: 0,
      position: 'bottom',
      marginV: 240,
      maxWordsPerLine: 4,
      maxChars: 28,
      animation: 'word',
      uppercase: false,
    },
  },
  caja: {
    label: 'Caja',
    hint: 'Texto sobre caja oscura translúcida, ideal para fondos claros',
    style: {
      fontFamily: 'Inter',
      fontSize: 64,
      fontWeight: 700,
      color: '#ffffff',
      highlightColor: '#38bdf8',
      outlineColor: '#000000',
      outlineWidth: 0,
      backgroundColor: '#09090b',
      backgroundOpacity: 0.72,
      position: 'bottom',
      marginV: 220,
      maxWordsPerLine: 5,
      maxChars: 32,
      animation: 'word',
      uppercase: false,
    },
  },
  impacto: {
    label: 'Impacto',
    hint: 'Mayúsculas grandes con palabra activa en naranja',
    style: {
      fontFamily: 'Inter',
      fontSize: 88,
      fontWeight: 800,
      color: '#ffffff',
      highlightColor: '#f97316',
      outlineColor: '#000000',
      outlineWidth: 8,
      backgroundColor: null,
      backgroundOpacity: 0,
      position: 'center',
      marginV: 320,
      maxWordsPerLine: 3,
      maxChars: 20,
      animation: 'word',
      uppercase: true,
    },
  },
};

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = SUBTITLE_PRESETS.clasico.style;

export const SubtitleStyleRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  style: SubtitleStyleSchema,
  createdAt: z.number().int(),
});
export type SubtitleStyleRecord = z.infer<typeof SubtitleStyleRecordSchema>;

export const CreateSubtitleStyleBodySchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    style: SubtitleStyleSchema,
  })
  .strict();

export const SubtitleStyleListSchema = z.object({
  data: z.array(SubtitleStyleRecordSchema),
  total: z.number().int().min(0),
});
