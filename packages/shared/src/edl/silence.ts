/**
 * Aritmética de detección de silencios. Todo funciones puras: el parseo del
 * stderr de FFmpeg y el cálculo de cortes se prueban sin ejecutar FFmpeg.
 */

/** Nombres primero (tupla literal): zod necesita una tupla, no `string[]`. */
export const SILENCE_PRESET_NAMES = ['soft', 'normal', 'aggressive'] as const;
export type SilencePreset = (typeof SILENCE_PRESET_NAMES)[number];

export const SILENCE_PRESETS: Record<
  SilencePreset,
  { noiseDb: number; minDurationMs: number; paddingMs: number }
> = {
  soft: { noiseDb: -40, minDurationMs: 700, paddingMs: 150 },
  normal: { noiseDb: -35, minDurationMs: 450, paddingMs: 100 },
  aggressive: { noiseDb: -30, minDurationMs: 300, paddingMs: 60 },
};

export const DEFAULT_SILENCE_PRESET: SilencePreset = 'normal';

/** Un corte nunca deja menos de esto: sonaría a chasquido. */
export const MIN_CUT_MS = 120;

export interface SilenceRange {
  startMs: number;
  endMs: number;
}

export interface PlannedCut {
  sourceInMs: number;
  sourceOutMs: number;
}

const START_RE = /silence_start:\s*(-?\d+(?:\.\d+)?)/;
const END_RE = /silence_end:\s*(-?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*(-?\d+(?:\.\d+)?))?/;
const MEAN_RE = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/;

const toMs = (seconds: number): number => Math.round(seconds * 1000);

/**
 * Empareja `silence_start` con `silence_end`. Si el vídeo termina en silencio,
 * FFmpeg no imprime `silence_end`: se cierra con la duración del original.
 */
export function parseSilenceOutput(
  stderr: string,
  sourceDurationMs?: number | null,
): SilenceRange[] {
  const ranges: SilenceRange[] = [];
  let openStart: number | null = null;

  for (const line of stderr.split('\n')) {
    const start = START_RE.exec(line);
    if (start) {
      if (openStart !== null) {
        // Dos `silence_start` seguidos sin cierre: el anterior se descarta.
        openStart = null;
      }
      openStart = Math.max(0, toMs(Number(start[1])));
      continue;
    }

    const end = END_RE.exec(line);
    if (end && openStart !== null) {
      const endMs = toMs(Number(end[1]));
      if (endMs > openStart) ranges.push({ startMs: openStart, endMs });
      openStart = null;
    }
  }

  if (openStart !== null && sourceDurationMs && sourceDurationMs > openStart) {
    ranges.push({ startMs: openStart, endMs: sourceDurationMs });
  }

  return ranges.sort((a, b) => a.startMs - b.startMs);
}

/** Nivel medio (`volumedetect`) en dBFS; null si no aparece en la salida. */
export function parseMeanVolume(stderr: string): number | null {
  const match = MEAN_RE.exec(stderr);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Ganancia a aplicar SOLO en el análisis cuando la grabación es muy baja.
 * Nunca se normaliza el original: solo se sube el nivel antes de medir.
 */
export function pickAnalysisGain(meanVolumeDb: number | null, targetDb = -35): number {
  if (meanVolumeDb === null || !Number.isFinite(meanVolumeDb)) return 0;
  if (meanVolumeDb >= -45) return 0;
  const gain = targetDb - meanVolumeDb;
  return Math.round(Math.min(Math.max(gain, 0), 40) * 10) / 10;
}

/**
 * Convierte silencios en cortes con padding aplicado AL CREARLOS (nunca al
 * renderizar), recortando al rango del vídeo y descartando lo que quedaría
 * por debajo de `MIN_CUT_MS`.
 */
export function planSilenceCuts(
  ranges: readonly SilenceRange[],
  options: { paddingMs: number; sourceDurationMs: number; minCutMs?: number },
): PlannedCut[] {
  const minCut = options.minCutMs ?? MIN_CUT_MS;
  const duration = Math.max(0, options.sourceDurationMs);
  const planned: PlannedCut[] = [];

  for (const range of ranges) {
    const sourceInMs = Math.max(0, Math.min(range.startMs + options.paddingMs, duration));
    const sourceOutMs = Math.max(0, Math.min(range.endMs - options.paddingMs, duration));
    if (sourceOutMs - sourceInMs < minCut) continue;

    const last = planned[planned.length - 1];
    if (last && sourceInMs <= last.sourceOutMs) {
      // Padding de dos silencios contiguos: se fusionan en un solo corte.
      last.sourceOutMs = Math.max(last.sourceOutMs, sourceOutMs);
      continue;
    }
    planned.push({ sourceInMs, sourceOutMs });
  }

  return planned;
}