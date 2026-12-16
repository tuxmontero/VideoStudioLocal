import type { TranscriptWord } from '../schemas/transcripts.js';
import type { SubtitleStyle } from '../schemas/subtitles.js';
import type { Timeline } from '../edl/timeline.js';

export interface MappedWord {
  idx: number;
  word: string;
  startMs: number;
  endMs: number;
  isFiller: boolean;
}

/**
 * Pasa las palabras de source time a output time según los segmentos
 * conservados. Una palabra partida por un corte se queda con el trozo
 * conservado; una palabra completamente dentro de un corte desaparece.
 */
export function mapWordsToOutput(
  words: readonly TranscriptWord[],
  timeline: Pick<Timeline, 'segments'>,
): MappedWord[] {
  const mapped: MappedWord[] = [];
  for (const word of words) {
    let startMs = Number.POSITIVE_INFINITY;
    let endMs = Number.NEGATIVE_INFINITY;
    for (const segment of timeline.segments) {
      const overlapIn = Math.max(word.startMs, segment.sourceInMs);
      const overlapOut = Math.min(word.endMs, segment.sourceOutMs);
      if (overlapOut <= overlapIn) continue;
      const outputStart = segment.outputInMs + (overlapIn - segment.sourceInMs);
      const outputEnd = segment.outputInMs + (overlapOut - segment.sourceInMs);
      if (outputStart < startMs) startMs = outputStart;
      if (outputEnd > endMs) endMs = outputEnd;
    }
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (!word.word.trim()) continue;
    mapped.push({
      idx: word.idx,
      word: word.word,
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      isFiller: word.isFiller,
    });
  }
  mapped.sort((a, b) => a.startMs - b.startMs || a.idx - b.idx);
  return mapped;
}

export interface CaptionWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface CaptionCue {
  startMs: number;
  endMs: number;
  text: string;
  words: CaptionWord[];
}

export interface CaptionOptions {
  /** Pausa entre palabras que fuerza un subtítulo nuevo. */
  maxGapMs?: number;
}

const SENTENCE_END = /[.!?…]["'»”)]*$/;

/**
 * Construye los subtítulos en tiempo de salida: corta por frase, pausa y
 * límites del estilo (palabras y caracteres). Es determinista y la usan
 * tanto la preview de Remotion como el render final.
 */
export function buildCaptionCues(
  words: readonly TranscriptWord[],
  timeline: Pick<Timeline, 'segments'>,
  style: Pick<SubtitleStyle, 'maxWordsPerLine' | 'maxChars'>,
  options: CaptionOptions = {},
): CaptionCue[] {
  const maxGapMs = options.maxGapMs ?? 600;
  const mapped = mapWordsToOutput(words, timeline);
  const cues: CaptionCue[] = [];
  let current: MappedWord[] = [];

  const flush = (): void => {
    if (!current.length) return;
    const first = current[0];
    const last = current[current.length - 1];
    if (!first || !last) {
      current = [];
      return;
    }
    const cueWords: CaptionWord[] = current.map((word) => ({
      text: word.word,
      startMs: word.startMs,
      endMs: word.endMs,
    }));
    cues.push({
      startMs: first.startMs,
      endMs: last.endMs,
      text: cueWords.map((word) => word.text).join(' '),
      words: cueWords,
    });
    current = [];
  };

  for (const word of mapped) {
    const previous = current[current.length - 1];
    if (previous) {
      const gap = word.startMs - previous.endMs;
      const projectedChars =
        current.reduce((sum, item) => sum + item.word.length + 1, 0) + word.word.length;
      if (
        gap > maxGapMs ||
        current.length >= style.maxWordsPerLine ||
        projectedChars > style.maxChars
      ) {
        flush();
      }
    }
    current.push(word);
    if (SENTENCE_END.test(word.word.trim())) flush();
  }
  flush();
  return cues;
}
