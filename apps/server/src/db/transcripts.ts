import { annotateFillers, type Transcript, type TranscriptWord } from '@videostudio/shared';
import type { Db } from './client.js';

interface TranscriptRow {
  id: string;
  video_id: string;
  language: string;
  model: string;
  duration_ms: number;
  word_count: number;
  text: string;
  created_at: number;
}

interface WordRow {
  idx: number;
  start_ms: number;
  end_ms: number;
  word: string;
  probability: number | null;
  is_filler: number;
}

const mapWord = (row: WordRow): TranscriptWord => ({
  idx: row.idx,
  startMs: row.start_ms,
  endMs: row.end_ms,
  word: row.word,
  probability: row.probability,
  isFiller: row.is_filler === 1,
});

export type TranscriptHeader = Omit<Transcript, 'words' | 'phrases'>;

export interface TranscriptsRepo {
  /** Reemplaza la transcripción del vídeo (palabras incluidas) en una transacción. */
  replace(input: {
    id: string;
    videoId: string;
    language: string;
    model: string;
    durationMs: number;
    words: readonly Omit<TranscriptWord, 'idx'>[];
  }): TranscriptHeader;
  byVideo(videoId: string): TranscriptHeader | null;
  words(videoId: string): TranscriptWord[];
  /**
   * Corrige el texto de palabras existentes conservando índices y tiempos.
   * Recalcula frases (texto) y marcas de muletilla; devuelve false si no hay transcripción.
   */
  updateWords(videoId: string, edits: ReadonlyArray<{ idx: number; word: string }>): boolean;
  /** Borra la transcripción del vídeo. Los cortes existentes no se tocan. */
  deleteByVideo(videoId: string): boolean;
}

export function createTranscriptsRepo(db: Db): TranscriptsRepo {
  const readHeader = (videoId: string): TranscriptHeader | null => {
    const row = db.prepare('SELECT * FROM transcripts WHERE video_id = ?').get(videoId) as
      | TranscriptRow
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      videoId: row.video_id,
      language: row.language,
      model: row.model,
      durationMs: row.duration_ms,
      wordCount: row.word_count,
      text: row.text,
      createdAt: row.created_at,
    };
  };

  return {
    replace(input) {
      const text = input.words.map((word) => word.word.trim()).filter(Boolean).join(' ');
      const run = db.transaction(() => {
        db.prepare('DELETE FROM transcripts WHERE video_id = ?').run(input.videoId);
        db.prepare(
          `INSERT INTO transcripts
             (id, video_id, language, model, duration_ms, word_count, text, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.videoId,
          input.language,
          input.model,
          input.durationMs,
          input.words.length,
          text,
          Date.now(),
        );

        const insert = db.prepare(
          `INSERT INTO transcript_words
             (transcript_id, idx, start_ms, end_ms, word, probability, is_filler)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        input.words.forEach((word, idx) => {
          insert.run(
            input.id,
            idx,
            word.startMs,
            word.endMs,
            word.word,
            word.probability,
            word.isFiller ? 1 : 0,
          );
        });
      });
      run();

      const header = readHeader(input.videoId);
      if (!header) throw new Error('No se pudo leer la transcripción recién guardada.');
      return header;
    },

    byVideo(videoId) {
      return readHeader(videoId);
    },

    words(videoId) {
      const transcript = readHeader(videoId);
      if (!transcript) return [];
      const rows = db
        .prepare('SELECT * FROM transcript_words WHERE transcript_id = ? ORDER BY idx ASC')
        .all(transcript.id) as WordRow[];
      return rows.map(mapWord);
    },

    updateWords(videoId, edits) {
      const header = readHeader(videoId);
      if (!header) return false;
      const rows = db
        .prepare('SELECT * FROM transcript_words WHERE transcript_id = ? ORDER BY idx ASC')
        .all(header.id) as WordRow[];
      const byIdx = new Map(rows.map((row) => [row.idx, row]));
      for (const edit of edits) {
        const row = byIdx.get(edit.idx);
        if (row) row.word = edit.word.trim();
      }
      const text = rows
        .map((row) => row.word.trim())
        .filter(Boolean)
        .join(' ');
      const flags = annotateFillers(rows.map((row) => row.word));
      const run = db.transaction(() => {
        const update = db.prepare(
          'UPDATE transcript_words SET word = ?, is_filler = ? WHERE transcript_id = ? AND idx = ?',
        );
        rows.forEach((row, index) => {
          update.run(row.word, flags[index] ? 1 : 0, header.id, row.idx);
        });
        db.prepare('UPDATE transcripts SET text = ?, word_count = ? WHERE id = ?').run(
          text,
          rows.length,
          header.id,
        );
      });
      run();
      return true;
    },

    deleteByVideo(videoId) {
      return db.prepare('DELETE FROM transcripts WHERE video_id = ?').run(videoId).changes > 0;
    },
  };
}