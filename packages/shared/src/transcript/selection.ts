import { MIN_CUT_MS } from '../edl/silence.js';
import type { TimedWord } from './words.js';

export interface SourceRange {
  sourceInMs: number;
  sourceOutMs: number;
}

export interface SelectionOptions {
  paddingMs?: number;
  sourceDurationMs: number;
  minCutMs?: number;
}

/**
 * Convierte una selección inclusiva de palabras en un rango del original.
 * El padding se acota a las palabras vecinas: nunca se come el habla de al lado.
 */
export function selectionToRange(
  words: readonly TimedWord[],
  startIndex: number,
  endIndex: number,
  options: SelectionOptions,
): SourceRange | null {
  if (!words.length) return null;
  if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex)) return null;
  if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) return null;
  if (endIndex >= words.length) return null;

  const padding = Math.max(0, options.paddingMs ?? 0);
  const minCut = options.minCutMs ?? MIN_CUT_MS;
  const first = words[startIndex];
  const last = words[endIndex];
  if (!first || !last) return null;

  const previous = startIndex > 0 ? words[startIndex - 1] : null;
  const next = endIndex + 1 < words.length ? words[endIndex + 1] : null;

  const lowerBound = previous ? previous.endMs : 0;
  const upperBound = next ? next.startMs : options.sourceDurationMs;

  const sourceInMs = Math.max(0, Math.min(first.startMs - padding, last.startMs));
  const sourceOutMs = Math.min(options.sourceDurationMs, Math.max(last.endMs + padding, last.endMs));

  const inMs = Math.max(sourceInMs, Math.min(lowerBound, first.startMs));
  const outMs = Math.min(sourceOutMs, Math.max(upperBound, last.endMs));

  if (outMs - inMs < minCut) return null;
  return { sourceInMs: Math.round(inMs), sourceOutMs: Math.round(outMs) };
}

export interface FillerRangeOptions {
  /** Muletillas separadas por menos de esto se cortan juntas. */
  gapMs?: number;
  minCutMs?: number;
}

/** Agrupa las muletillas marcadas en rangos listos para crear cortes. */
export function mergeFillerRanges(
  words: readonly (TimedWord & { isFiller: boolean })[],
  options: FillerRangeOptions = {},
): Array<{ startIndex: number; endIndex: number; sourceInMs: number; sourceOutMs: number }> {
  const gapMs = options.gapMs ?? 250;
  const minCut = options.minCutMs ?? MIN_CUT_MS;
  const ranges: Array<{
    startIndex: number;
    endIndex: number;
    sourceInMs: number;
    sourceOutMs: number;
  }> = [];

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (!word?.isFiller) continue;

    const last = ranges[ranges.length - 1];
    if (last && word.startMs - last.sourceOutMs <= gapMs) {
      last.endIndex = index;
      last.sourceOutMs = Math.max(last.sourceOutMs, word.endMs);
      continue;
    }
    ranges.push({
      startIndex: index,
      endIndex: index,
      sourceInMs: word.startMs,
      sourceOutMs: word.endMs,
    });
  }

  return ranges.filter((range) => range.sourceOutMs - range.sourceInMs >= minCut);
}