import type { TranscriptWord } from '../schemas/transcripts.js';

/** Estimación conservadora: ~4 caracteres por token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface TranscriptChunk {
  startIndex: number;
  endIndex: number;
  sourceStartMs: number;
  sourceEndMs: number;
  text: string;
}

/**
 * Agrupa palabras con timestamps en fragmentos que caben en el presupuesto de
 * tokens sin partir palabras. Lanza un error si hace falta más de maxChunks.
 */
export function chunkTranscriptForTokenBudget(
  words: readonly TranscriptWord[],
  maxTokens: number,
  maxChunks = 10,
): TranscriptChunk[] {
  if (!Number.isFinite(maxTokens) || maxTokens < 32) {
    throw new Error('El presupuesto de tokens es demasiado pequeño.');
  }
  const chunks: TranscriptChunk[] = [];
  let current: TranscriptWord[] = [];
  let currentText = '';

  const flush = (): void => {
    const first = current[0];
    const last = current[current.length - 1];
    if (!first || !last) {
      current = [];
      currentText = '';
      return;
    }
    chunks.push({
      startIndex: first.idx,
      endIndex: last.idx,
      sourceStartMs: first.startMs,
      sourceEndMs: last.endMs,
      text: currentText.trim(),
    });
    current = [];
    currentText = '';
  };

  for (const word of words) {
    const nextText = currentText ? `${currentText} ${word.word}` : word.word;
    if (current.length > 0 && estimateTokens(nextText) > maxTokens) {
      flush();
      if (chunks.length >= maxChunks) {
        throw new Error(
          `La transcripción necesita más de ${maxChunks} fragmentos para ${maxTokens} tokens; sube contextTokens o usa un modelo con más contexto.`,
        );
      }
    }
    current.push(word);
    currentText = currentText ? `${currentText} ${word.word}` : word.word;
  }
  flush();
  if (chunks.length > maxChunks) {
    throw new Error(
      `La transcripción necesita más de ${maxChunks} fragmentos para ${maxTokens} tokens; sube contextTokens o usa un modelo con más contexto.`,
    );
  }
  return chunks;
}
