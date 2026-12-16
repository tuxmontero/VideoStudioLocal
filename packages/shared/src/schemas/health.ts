import { z } from 'zod';

export const CheckStatusSchema = z.enum(['ok', 'warn', 'fail', 'unknown']);

export const CheckSchema = z.object({
  status: CheckStatusSchema,
  detail: z.string().optional(),
  error: z.string().optional(),
});

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  checks: z.object({
    database: CheckSchema,
    ffmpeg: CheckSchema,
    dataDir: CheckSchema,
    whisper: CheckSchema,
  }),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type HealthCheck = z.infer<typeof CheckSchema>;
export type CheckStatus = z.infer<typeof CheckStatusSchema>;