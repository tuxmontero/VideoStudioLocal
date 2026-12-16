/**
 * Muletillas en español. Se marcan como propuesta: quitarlas siempre es una
 * acción explícita de la persona usuaria (los demostrativos pueden ser legítimos).
 */
export const FILLER_WORDS = [
  'eh',
  'ehh',
  'em',
  'emm',
  'este',
  'esto',
  'bueno',
  'pues',
  'vale',
  'sabes',
  'digamos',
  'tipo',
  'obviamente',
] as const;

/** Muletillas de dos palabras; se marcan ambos tokens. */
export const FILLER_PHRASES = [['o', 'sea']] as const;

const FILLER_SET = new Set<string>(FILLER_WORDS);

/** "¿Eh?" → "eh"; "Éste" → "este"; "…" → "". */
export function normalizeWord(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim();
}

export function isFillerWord(raw: string): boolean {
  return FILLER_SET.has(normalizeWord(raw));
}

/** Marca muletillas incluyendo las de dos palabras ("o sea"). */
export function annotateFillers(words: readonly string[]): boolean[] {
  const flags = words.map((word) => isFillerWord(word));
  for (let index = 0; index < words.length - 1; index += 1) {
    const pair = [normalizeWord(words[index] ?? ''), normalizeWord(words[index + 1] ?? '')];
    if (FILLER_PHRASES.some(([first, second]) => pair[0] === first && pair[1] === second)) {
      flags[index] = true;
      flags[index + 1] = true;
    }
  }
  return flags;
}

export interface TimedWord {
  word: string;
  startMs: number;
  endMs: number;
}

export interface Phrase {
  startIndex: number;
  endIndex: number;
  startMs: number;
  endMs: number;
  text: string;
}

const SENTENCE_END = /[.!?…]$/;

/**
 * Agrupa palabras en frases por puntuación, pausa o longitud. La misma función
 * se reutilizará para los subtítulos de F4.
 */
export function groupWordsIntoPhrases(
  words: readonly TimedWord[],
  options: { maxChars?: number; maxGapMs?: number } = {},
): Phrase[] {
  const maxChars = options.maxChars ?? 90;
  const maxGapMs = options.maxGapMs ?? 600;
  const phrases: Phrase[] = [];
  let current: TimedWord[] = [];
  let startIndex = 0;

  const flush = (endIndex: number): void => {
    if (!current.length) return;
    phrases.push({
      startIndex,
      endIndex,
      startMs: current[0]?.startMs ?? 0,
      endMs: current[current.length - 1]?.endMs ?? 0,
      text: current.map((word) => word.word).join(' '),
    });
    current = [];
    startIndex = endIndex + 1;
  };

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (!word) continue;
    const previous = current[current.length - 1];

    if (previous) {
      const gap = word.startMs - previous.endMs;
      const projected = [...current, word].map((item) => item.word).join(' ').length;
      if (gap > maxGapMs || projected > maxChars) flush(index - 1);
    }

    current.push(word);

    const raw = word.word.trim();
    if (SENTENCE_END.test(raw) || raw === '') flush(index);
  }

  flush(words.length - 1);
  return phrases;
}