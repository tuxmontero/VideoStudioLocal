import { z } from 'zod';

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const text = (fallback: string) =>
  z.preprocess(emptyToUndefined, z.string().min(1).default(fallback));

const port = (fallback: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(fallback));

const int = (fallback: number, min: number, max: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(fallback));

/** "true"/"1" → true; "false"/"0" o vacío → false. */
const flag = (fallback: boolean) =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(['true', 'false', '1', '0'])
      .default(fallback ? 'true' : 'false')
      .transform((value) => value === 'true' || value === '1'),
  );

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export const ConfigSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'production', 'test']).default('production')),
  HOST: text('127.0.0.1'),
  PORT: port(3000),
  DATA_DIR: text('/data'),
  FFMPEG_PATH: text('/usr/bin/ffmpeg'),
  FFPROBE_PATH: text('/usr/bin/ffprobe'),
  WHISPER_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), {
        message: 'debe ser una URL http(s) con host y puerto',
      })
      .default('http://whisper:8000'),
  ),
  /** Tiempo máximo de una transcripción (streaming NDJSON). */
  WHISPER_TIMEOUT_MS: int(1_800_000, 10_000, 7_200_000),
  LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(LOG_LEVELS).default('info')),
  /** Límite de subida en MB (multipart, en streaming). */
  MAX_UPLOAD_MB: int(8192, 1, 65536),
  /** Script de sondeo real de encoders (copiado a la imagen). */
  GPU_PROBE_PATH: text('/usr/local/bin/gpu-probe.sh'),
  /** Altura del proxy 720p vertical (1080x1920 → 720x1280). */
  PROXY_HEIGHT: int(1280, 240, 2160),
  /** Desactiva NVENC/QSV/VAAPI y usa solo CPU (depuración). */
  FORCE_CPU: flag(false),
  APP_VERSION: text('0.0.0'),
  /** Ruta a la carpeta de migraciones SQL. Por defecto, la del paquete. */
  MIGRATIONS_DIR: z.preprocess(emptyToUndefined, z.string().optional()),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Valida el entorno una sola vez, con mensajes de error legibles. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Configuración inválida:\n${issues}`);
  }
  return parsed.data;
}

/** Config determinista para tests, sin depender de process.env. */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return ConfigSchema.parse({
    NODE_ENV: 'test',
    DATA_DIR: '/tmp/videostudio-test',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}