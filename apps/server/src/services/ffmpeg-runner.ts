import { spawn } from 'node:child_process';

export interface FfmpegRunOptions {
  args: string[];
  durationMs?: number | null;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface FfmpegRunResult {
  code: number | null;
  stderr: string;
  aborted: boolean;
}

/**
 * Ejecuta FFmpeg con `spawn` y array de argumentos (nunca `shell: true`).
 * El proceso va en su propio grupo (`detached`) para poder cancelarlo entero,
 * incluidos los hijos que abra el filtro.
 */
export class FfmpegRunner {
  constructor(
    private readonly ffmpegPath: string,
    private readonly timeoutMs = 30 * 60_000,
  ) {}

  run(options: FfmpegRunOptions): Promise<FfmpegRunResult> {
    return new Promise((resolve, reject) => {
      const args = [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-nostats',
        '-progress',
        'pipe:1',
        ...options.args,
      ];

      const child = spawn(this.ffmpegPath, args, {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';
      let stdoutBuffer = '';
      let aborted = false;
      let lastFraction = -1;

      const killGroup = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          try {
            child.kill(signal);
          } catch {
            // el proceso ya no existe
          }
        }
      };

      const onAbort = (): void => {
        aborted = true;
        killGroup('SIGTERM');
        // Si no cede, se mata el grupo 3 s después.
        setTimeout(() => killGroup('SIGKILL'), 3000).unref();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const timeout = setTimeout(() => {
        killGroup('SIGKILL');
        reject(new Error(`FFmpeg superó el tiempo máximo (${Math.round(this.timeoutMs / 1000)} s).`));
      }, this.timeoutMs);
      timeout.unref();

      const emitProgress = (fraction: number): void => {
        if (!options.onProgress) return;
        const clamped = Math.min(Math.max(fraction, 0), 1);
        if (clamped === lastFraction) return;
        if (clamped < 1 && lastFraction >= 0 && clamped - lastFraction < 0.005) return;
        lastFraction = clamped;
        options.onProgress(clamped);
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split('\n');
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
          const [key, value] = line.split('=');
          if (key === 'out_time_us' || key === 'out_time_ms') {
            const micros = Number(value);
            const durationMs = options.durationMs ?? 0;
            if (durationMs > 0 && Number.isFinite(micros)) {
              emitProgress(micros / 1000 / durationMs);
            }
          } else if (key === 'progress' && value === 'end') {
            emitProgress(1);
          }
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-8000);
      });

      child.on('error', (error) => {
        clearTimeout(timeout);
        options.signal?.removeEventListener('abort', onAbort);
        reject(new Error(`No se pudo ejecutar FFmpeg: ${error.message}`));
      });

      child.on('close', (code) => {
        clearTimeout(timeout);
        options.signal?.removeEventListener('abort', onAbort);
        if (aborted) {
          resolve({ code, stderr: stderr.trim(), aborted: true });
          return;
        }
        if (code !== 0) {
          reject(
            new Error(
              `FFmpeg terminó con código ${code ?? 'desconocido'}: ${stderr.trim().split('\n').slice(-4).join(' ') || 'sin salida'}`,
            ),
          );
          return;
        }
        resolve({ code, stderr: stderr.trim(), aborted: false });
      });
    });
  }
}