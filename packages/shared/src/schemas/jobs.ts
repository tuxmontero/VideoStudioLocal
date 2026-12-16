import { z } from 'zod';

export const JOB_STATUSES = [
  'queued',
  'running',
  /** Congelado con SIGSTOP; conserva el proceso y el progreso. */
  'paused',
  'done',
  'error',
  'cancelled',
  /** El proceso desapareció (reinicio del contenedor) sin terminar. */
  'interrupted',
] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_TYPES = [
  'prepare_video',
  'detect_silence',
  'transcribe',
  'export_video',
  'auto_edit',
] as const;
export const JobTypeSchema = z.enum(JOB_TYPES);
export type JobType = (typeof JOB_TYPES)[number];

export const JobSchema = z.object({
  id: z.string().min(1),
  type: JobTypeSchema,
  videoId: z.string().nullable(),
  status: JobStatusSchema,
  lane: z.string().nullable(),
  /** Porcentaje 0-100. */
  progress: z.number().min(0).max(100),
  stage: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  finishedAt: z.number().int().nullable(),
  /** Última vez que se pausó (para auditar cuánto estuvo parado). */
  pausedAt: z.number().int().nullable(),
});
export type Job = z.infer<typeof JobSchema>;

/** Respuesta común al encolar un trabajo. */
export const JobAcceptedSchema = z.object({
  jobId: z.string().min(1),
  status: z.literal('queued'),
});

export const JobListSchema = z.object({
  data: z.array(JobSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});