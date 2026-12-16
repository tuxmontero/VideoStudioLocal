/**
 * EDL no destructiva: los CORTES son la fuente de verdad y la línea de tiempo
 * se deriva de ellos. Todo en milisegundos de tiempo de ORIGEN (source time).
 *
 * Invariantes:
 *  - El vídeo original nunca se modifica.
 *  - Activar/desactivar un corte no reescribe segmentos: solo cambia el booleano.
 *  - El padding de los cortes ya viene aplicado por quien los crea.
 */

export const CUT_REASONS = [
  'silence',
  'filler',
  'retake',
  'manual',
  'text_selection',
] as const;

export type CutReason = (typeof CUT_REASONS)[number];

export interface EdlCut {
  id: string;
  sourceInMs: number;
  sourceOutMs: number;
  enabled: boolean;
  reason: CutReason;
}

export interface TimelineSegment {
  /** Inicio en el vídeo original. */
  sourceInMs: number;
  /** Fin en el vídeo original. */
  sourceOutMs: number;
  /** Inicio en la línea de tiempo resultante. */
  outputInMs: number;
  /** Fin en la línea de tiempo resultante. */
  outputOutMs: number;
}

export interface Timeline {
  segments: TimelineSegment[];
  /** Duración del vídeo original. */
  sourceDurationMs: number;
  /** Duración resultante tras aplicar los cortes activos. */
  outputDurationMs: number;
  /** Milisegundos eliminados por los cortes activos. */
  removedMs: number;
}

interface Range {
  inMs: number;
  outMs: number;
}

/**
 * Normaliza los cortes activos: recorta al rango válido, descarta los vacíos,
 * los ordena y fusiona los que se solapan o se tocan.
 */
export function normalizeCuts(
  cuts: readonly EdlCut[],
  sourceDurationMs: number,
): Range[] {
  const ranges: Range[] = [];
  for (const cut of cuts) {
    if (!cut.enabled) continue;
    const inMs = Math.max(0, Math.min(cut.sourceInMs, sourceDurationMs));
    const outMs = Math.max(0, Math.min(cut.sourceOutMs, sourceDurationMs));
    if (outMs <= inMs) continue;
    ranges.push({ inMs, outMs });
  }

  ranges.sort((a, b) => a.inMs - b.inMs || a.outMs - b.outMs);

  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.inMs <= last.outMs) {
      if (range.outMs > last.outMs) last.outMs = range.outMs;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/** Deriva la línea de tiempo de salida a partir de los cortes activos. */
export function deriveTimeline(
  cuts: readonly EdlCut[],
  sourceDurationMs: number,
): Timeline {
  const duration = Math.max(0, sourceDurationMs);
  const removed = normalizeCuts(cuts, duration);

  const segments: TimelineSegment[] = [];
  let sourceCursor = 0;
  let outputCursor = 0;

  for (const cut of removed) {
    if (cut.inMs > sourceCursor) {
      const length = cut.inMs - sourceCursor;
      segments.push({
        sourceInMs: sourceCursor,
        sourceOutMs: cut.inMs,
        outputInMs: outputCursor,
        outputOutMs: outputCursor + length,
      });
      outputCursor += length;
    }
    sourceCursor = Math.max(sourceCursor, cut.outMs);
  }

  if (sourceCursor < duration) {
    const length = duration - sourceCursor;
    segments.push({
      sourceInMs: sourceCursor,
      sourceOutMs: duration,
      outputInMs: outputCursor,
      outputOutMs: outputCursor + length,
    });
    outputCursor += length;
  }

  const removedMs = removed.reduce((acc, r) => acc + (r.outMs - r.inMs), 0);

  return { segments, sourceDurationMs: duration, outputDurationMs: outputCursor, removedMs };
}

/**
 * Convierte un instante de origen a instante de salida.
 * Devuelve `null` si cae dentro de un corte activo (no existe en la salida).
 */
export function mapSourceToOutput(timeline: Timeline, sourceMs: number): number | null {
  if (sourceMs < 0 || sourceMs > timeline.sourceDurationMs) return null;
  for (const segment of timeline.segments) {
    if (sourceMs >= segment.sourceInMs && sourceMs <= segment.sourceOutMs) {
      return segment.outputInMs + (sourceMs - segment.sourceInMs);
    }
  }
  return null;
}

/**
 * Convierte un instante de salida a instante de origen.
 *
 * La costura entre dos segmentos pertenece al SIGUIENTE segmento: en la salida
 * el instante 1000 de un corte 1000→2000 es ya el primer fotograma conservado
 * (origen 2000), no el último anterior. El final exacto de la salida se ancla
 * al final del último segmento.
 */
export function mapOutputToSource(timeline: Timeline, outputMs: number): number | null {
  if (outputMs < 0 || outputMs > timeline.outputDurationMs) return null;
  for (const segment of timeline.segments) {
    if (outputMs >= segment.outputInMs && outputMs < segment.outputOutMs) {
      return segment.sourceInMs + (outputMs - segment.outputInMs);
    }
  }
  const last = timeline.segments[timeline.segments.length - 1];
  if (last && outputMs === timeline.outputDurationMs) return last.sourceOutMs;
  return null;
}

/**
 * Convierte un rango de origen en su ventana visible en la salida. Si el
 * rango cruza cortes, se queda con el mínimo inicio y máximo fin de los tramos
 * conservados (en la salida el hueco cortado no existe). Devuelve null si el
 * rango entero cae en cortes activos.
 */
export function mapRangeToOutput(
  timeline: Timeline,
  sourceInMs: number,
  sourceOutMs: number,
): { startMs: number; endMs: number } | null {
  const inMs = Math.max(0, Math.min(sourceInMs, timeline.sourceDurationMs));
  const outMs = Math.max(0, Math.min(sourceOutMs, timeline.sourceDurationMs));
  if (outMs <= inMs) return null;

  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const segment of timeline.segments) {
    const overlapIn = Math.max(inMs, segment.sourceInMs);
    const overlapOut = Math.min(outMs, segment.sourceOutMs);
    if (overlapOut <= overlapIn) continue;
    const mappedStart = segment.outputInMs + (overlapIn - segment.sourceInMs);
    const mappedEnd = segment.outputInMs + (overlapOut - segment.sourceInMs);
    if (mappedStart < start) start = mappedStart;
    if (mappedEnd > end) end = mappedEnd;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { startMs: Math.round(start), endMs: Math.round(end) };
}

/**
 * ¿Un rango de origen ha desaparecido por completo de la salida?
 * Se usa para marcar overlays "huérfanos" tras un corte, nunca para borrarlos.
 * Un rango totalmente cubierto por cortes activos devuelve `true`.
 */
export function isRangeRemoved(
  cuts: readonly EdlCut[],
  sourceInMs: number,
  sourceOutMs: number,
  sourceDurationMs: number,
): boolean {
  const inMs = Math.max(0, Math.min(sourceInMs, sourceDurationMs));
  const outMs = Math.max(0, Math.min(sourceOutMs, sourceDurationMs));
  if (outMs <= inMs) return true;

  const coverage = normalizeCuts(cuts, sourceDurationMs);
  let cursor = inMs;
  for (const range of coverage) {
    if (range.outMs <= cursor) continue;
    if (range.inMs > cursor) return false; // hueco sin cortar
    cursor = Math.max(cursor, range.outMs);
    if (cursor >= outMs) return true;
  }
  return false;
}