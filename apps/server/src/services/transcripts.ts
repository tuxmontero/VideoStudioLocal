import {
  groupWordsIntoPhrases,
  type Transcript,
  type TranscriptWord,
} from '@videostudio/shared';
import type { TranscriptsRepo } from '../db/transcripts.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';

interface TranscriptServiceDeps {
  transcripts: TranscriptsRepo;
  videos: VideosRepo;
}

/** Lectura de transcripciones: cabecera + palabras + frases derivadas. */
export class TranscriptService {
  constructor(private readonly deps: TranscriptServiceDeps) {}

  byVideo(videoId: string): Transcript {
    this.requireVideo(videoId);
    const header = this.deps.transcripts.byVideo(videoId);
    if (!header) throw new HttpError(404, 'Ese vídeo no tiene transcripción.');

    const words: TranscriptWord[] = this.deps.transcripts.words(videoId);
    return {
      ...header,
      words,
      phrases: groupWordsIntoPhrases(
        words.map((word) => ({ word: word.word, startMs: word.startMs, endMs: word.endMs })),
      ),
    };
  }

  updateWords(
    videoId: string,
    input: Array<{ idx: number; word: string }>,
  ): Transcript {
    this.requireVideo(videoId);
    const header = this.deps.transcripts.byVideo(videoId);
    if (!header) throw new HttpError(404, 'Ese vídeo no tiene transcripción.');
    const existing = new Set(this.deps.transcripts.words(videoId).map((word) => word.idx));
    for (const edit of input) {
      if (!existing.has(edit.idx)) {
        throw new HttpError(400, `La palabra ${edit.idx} no existe en la transcripción.`);
      }
    }
    this.deps.transcripts.updateWords(videoId, input);
    return this.byVideo(videoId);
  }

  remove(videoId: string): { deleted: boolean } {
    this.requireVideo(videoId);
    return { deleted: this.deps.transcripts.deleteByVideo(videoId) };
  }

  private requireVideo(videoId: string): void {
    if (!this.deps.videos.byId(videoId)) throw new HttpError(404, 'Vídeo no encontrado.');
  }
}