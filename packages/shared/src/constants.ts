/** Prefijo de todas las rutas HTTP de la API. */
export const API_PREFIX = '/api';

/** Subcarpetas que el servidor espera dentro de DATA_DIR (y crea si faltan). */
export const DATA_SUBDIRS = [
  'uploads',
  'media',
  'proxies',
  'temp',
  'exports',
  'db',
  'watch',
  'backups',
] as const;

export type DataSubdir = (typeof DATA_SUBDIRS)[number];

/**
 * Concurrencia por carril de encoder. Los valores son deliberadamente bajos:
 * las GPU de consumo limitan las sesiones NVENC y aquí conviven Whisper y
 * (opcionalmente) Ollama en la misma VRAM.
 */
export const DEFAULT_LANE_CONCURRENCY = {
  nvenc: 2,
  qsv: 1,
  vaapi: 1,
  cpu: 1,
} as const;

export type EncoderLane = keyof typeof DEFAULT_LANE_CONCURRENCY;

/** Extensiones aceptadas por la biblioteca de medios. */
export const MEDIA_EXTENSIONS = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif'],
  vector: ['.svg'],
  video: ['.mp4', '.mov', '.m4v', '.webm', '.mkv'],
  audio: ['.m4a', '.wav', '.mp3', '.aac', '.flac'],
} as const;

/** Formatos de export soportados (validación posterior en F4). */
export const EXPORT_TARGETS = ['reels', 'tiktok', 'shorts', 'master'] as const;