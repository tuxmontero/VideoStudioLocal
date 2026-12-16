import { describe, expect, it } from 'vitest';
import { annotateFillers, groupWordsIntoPhrases, isFillerWord, normalizeWord } from '../src/transcript/words.js';
import { mergeFillerRanges, selectionToRange } from '../src/transcript/selection.js';

describe('muletillas', () => {
  it('normaliza mayúsculas, tildes y puntuación', () => {
    expect(normalizeWord('¿Eh?')).toBe('eh');
    expect(normalizeWord('Éste')).toBe('este');
    expect(normalizeWord('…')).toBe('');
    expect(isFillerWord('EH')).toBe(true);
    expect(isFillerWord('estupendo')).toBe(false);
    expect(isFillerWord('así')).toBe(false);
  });

  it('marca muletillas y la locución "o sea"', () => {
    expect(annotateFillers(['eh', 'esto', 'es', 'o', 'sea', 'bueno'])).toEqual([
      true,
      true,
      false,
      true,
      true,
      true,
    ]);
  });
});

describe('groupWordsIntoPhrases', () => {
  const word = (text: string, startMs: number, endMs: number) => ({ word: text, startMs, endMs });

  it('corta por puntuación, pausa larga y longitud máxima', () => {
    const phrases = groupWordsIntoPhrases(
      [
        word('Hola.', 0, 500),
        word('Esto', 600, 900),
        word('sigue', 900, 1200),
        word('aquí', 1800, 2200),
        word('y', 2300, 2400),
        word('termina', 2400, 2800),
        word('ya', 2800, 3000),
      ],
      { maxChars: 12, maxGapMs: 400 },
    );
    // "Hola." cierra frase; la pausa de 600 ms separa "Esto sigue"; el límite
    // de 12 caracteres parte "aquí y" de "termina ya".
    expect(phrases.map((phrase) => phrase.text)).toEqual([
      'Hola.',
      'Esto sigue',
      'aquí y',
      'termina ya',
    ]);
    expect(phrases[0]).toMatchObject({ startIndex: 0, endIndex: 0, startMs: 0, endMs: 500 });
    expect(phrases[1]).toMatchObject({ startIndex: 1, endIndex: 2, startMs: 600, endMs: 1200 });
    expect(phrases[2]).toMatchObject({ startIndex: 3, endIndex: 4 });
    expect(phrases[3]).toMatchObject({ startIndex: 5, endIndex: 6 });
  });

  it('sin palabras no hay frases', () => {
    expect(groupWordsIntoPhrases([])).toEqual([]);
  });
});

describe('selectionToRange', () => {
  const words = [
    { word: 'uno', startMs: 1000, endMs: 1400 },
    { word: 'dos', startMs: 1500, endMs: 2000 },
    { word: 'tres', startMs: 3000, endMs: 3600 },
  ];

  it('aplica padding acotado por las palabras vecinas', () => {
    expect(
      selectionToRange(words, 1, 1, { paddingMs: 80, sourceDurationMs: 10_000 }),
    ).toEqual({ sourceInMs: 1420, sourceOutMs: 2080 });
    // El padding no invade "uno" (termina en 1400) ni "tres" (empieza en 3000)
    expect(
      selectionToRange(words, 1, 1, { paddingMs: 500, sourceDurationMs: 10_000 }),
    ).toEqual({ sourceInMs: 1400, sourceOutMs: 2500 });
    expect(
      selectionToRange(words, 2, 2, { paddingMs: 500, sourceDurationMs: 10_000 }),
    ).toEqual({ sourceInMs: 2500, sourceOutMs: 4100 });
  });

  it('rechaza índices inválidos o invertidos', () => {
    expect(selectionToRange(words, 2, 1, { sourceDurationMs: 10_000 })).toBeNull();
    expect(selectionToRange(words, -1, 1, { sourceDurationMs: 10_000 })).toBeNull();
    expect(selectionToRange(words, 0, 3, { sourceDurationMs: 10_000 })).toBeNull();
    expect(selectionToRange([], 0, 0, { sourceDurationMs: 10_000 })).toBeNull();
  });

  it('descarta selecciones por debajo del mínimo audible', () => {
    const short = [{ word: 'eh', startMs: 1000, endMs: 1050 }];
    expect(selectionToRange(short, 0, 0, { paddingMs: 0, sourceDurationMs: 10_000 })).toBeNull();
    expect(selectionToRange(short, 0, 0, { paddingMs: 40, sourceDurationMs: 10_000 })).toEqual({
      sourceInMs: 960,
      sourceOutMs: 1090,
    });
  });
});

describe('mergeFillerRanges', () => {
  const item = (word: string, startMs: number, endMs: number, isFiller: boolean) => ({
    word,
    startMs,
    endMs,
    isFiller,
  });

  it('agrupa muletillas separadas por menos del hueco y descarta cortas', () => {
    const ranges = mergeFillerRanges([
      item('eh', 1000, 1100, true),
      item('emm', 1200, 1400, true),
      item('hola', 1500, 1900, false),
      item('este', 3000, 3350, true),
      item('x', 5000, 5040, true),
    ]);
    expect(ranges).toEqual([
      { startIndex: 0, endIndex: 1, sourceInMs: 1000, sourceOutMs: 1400 },
      { startIndex: 3, endIndex: 3, sourceInMs: 3000, sourceOutMs: 3350 },
    ]);
  });
});