import { z } from 'zod';

export const ENCODER_LANES = ['nvenc', 'qsv', 'vaapi', 'cpu'] as const;
export const EncoderLaneSchema = z.enum(ENCODER_LANES);

/** Resultado de una prueba REAL de encoder (1 s de testsrc2 a `-f null -`). */
export const HardwareEncoderSchema = z.object({
  encoder: z.string().min(1),
  device: z.string().default(''),
  lane: EncoderLaneSchema,
  status: z.enum(['ok', 'fail']),
  error: z.string().nullable().optional(),
});
export type HardwareEncoder = z.infer<typeof HardwareEncoderSchema>;

export const HardwareSummarySchema = z.object({
  ok: z.number().int().min(0),
  total: z.number().int().min(0),
  elapsedSeconds: z.number().int().min(0),
});

export const HardwareProbeSchema = z.object({
  id: z.string().min(1),
  probedAt: z.number().int(),
  ffmpegVersion: z.string().nullable().optional(),
  gpuName: z.string().nullable().optional(),
  gpuDriver: z.string().nullable().optional(),
  gpuMemoryMb: z.number().int().nullable().optional(),
  summary: HardwareSummarySchema,
  encoders: z.array(HardwareEncoderSchema),
});
export type HardwareProbe = z.infer<typeof HardwareProbeSchema>;

/** Concurrencia editable por carril (se persiste en `encoder_lanes`). */
export const LaneConfigSchema = z.object({
  lane: EncoderLaneSchema,
  concurrency: z.number().int().min(0).max(8),
  enabled: z.boolean(),
});
export type LaneConfig = z.infer<typeof LaneConfigSchema>;

export const LaneUpdateSchema = z
  .object({ lanes: z.array(LaneConfigSchema).min(1).max(4) })
  .strict();
export type LaneUpdate = z.infer<typeof LaneUpdateSchema>;

export const HardwareStateSchema = z.object({
  probe: HardwareProbeSchema.nullable(),
  lanes: z.array(LaneConfigSchema),
  inUse: z.record(EncoderLaneSchema, z.number().int().min(0)),
});
export type HardwareState = z.infer<typeof HardwareStateSchema>;