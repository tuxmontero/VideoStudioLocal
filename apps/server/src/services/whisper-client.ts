import { WhisperEventSchema, type WhisperWord } from '@videostudio/shared';
import type { Logger } from 'pino';

export interface WhisperResult {
  language: string;
  model: string;
  durationMs: number;
  words: WhisperWord[];
}

export interface WhisperTranscribeOptions {
  /** Ruta relativa dentro de /data (`uploads/<id>/original.mp4`). */
  path: string;
  /** `es` o `auto`; `auto` deja decidir al modelo. */
  language?: string;
  signal: AbortSignal;
  onProgress: (percent: number, stage: string) => void;
}

interface WhisperClientDeps {
  baseUrl: string;
  timeoutMs: number;
  logger: Logger;
}

/**
 * Cliente NDJSON del worker de transcripción. El progreso llega por líneas y el
 * resultado solo existe al final; cancelar el job aborta la petición y el
 * worker deja de iterar segmentos.
 */
export class WhisperClient {
  constructor(private readonly deps: WhisperClientDeps) {}

  async transcribe(options: WhisperTranscribeOptions): Promise<WhisperResult> {
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (options.signal.aborted) abort();
    options.signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => controller.abort(), this.deps.timeoutMs);
    timeout.unref?.();

    const url = `${this.deps.baseUrl.replace(/\/+$/, '')}/v1/transcribe`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          path: options.path,
          language: options.language === 'auto' ? 'auto' : (options.language ?? 'es'),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(
          `El worker de transcripción respondió ${response.status}. ¿Está sano? (make logs)`,
        );
      }
      if (!response.body) {
        throw new Error('El worker de transcripción no devolvió cuerpo en streaming.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let result: WhisperResult | null = null;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf('\n');
          if (!line) continue;

          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            throw new Error('El worker de transcripción envió una línea NDJSON inválida.');
          }

          const checked = WhisperEventSchema.safeParse(parsed);
          if (!checked.success) {
            throw new Error('El worker de transcripción envió un evento desconocido.');
          }
          const event = checked.data;

          if (event.type === 'progress') {
            options.onProgress(event.progress, event.stage ?? 'transcribiendo');
          } else if (event.type === 'error') {
            throw new Error(`El worker de transcripción falló: ${event.error}`);
          } else {
            result = {
              language: event.language,
              model: event.model,
              durationMs: event.durationMs,
              words: event.words,
            };
          }
        }
      }

      if (!result) {
        throw new Error('El worker cerró el flujo sin devolver la transcripción.');
      }
      return result;
    } catch (error) {
      if (options.signal.aborted) throw new Error('Transcripción cancelada.');
      if (controller.signal.aborted) {
        throw new Error(
          `La transcripción superó el tiempo máximo (${Math.round(this.deps.timeoutMs / 60_000)} min).`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      options.signal.removeEventListener('abort', abort);
    }
  }
}