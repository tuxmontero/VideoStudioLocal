import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import type { Logger } from 'pino';
import type { ProcessControls } from './ffmpeg-runner.js';

export interface RenderWorkerInput {
  props: unknown;
  outputLocation: string;
}

export interface RenderWorkerOptions {
  input: RenderWorkerInput;
  signal: AbortSignal;
  /** 0-1 */
  onProgress: (fraction: number) => void;
  onSpawn?: (controls: ProcessControls) => void;
}

/** Interfaz para inyectar un worker falso en tests. */
export interface RenderWorker {
  render(options: RenderWorkerOptions): Promise<void>;
}

interface RemotionWorkerDeps {
  logger: Logger;
  /** Por defecto, el entrypoint de @videostudio/remotion/render-worker. */
  workerPath?: string;
  workerCwd?: string;
  timeoutMs?: number;
}

/**
 * Lanza el render-worker de Remotion como proceso hijo en su propio grupo de
 * procesos. Así el job puede pausar (SIGSTOP), reanudar y cancelar (SIGTERM al
 * grupo) igual que un FFmpeg.
 */
export class RemotionRenderWorker implements RenderWorker {
  constructor(private readonly deps: RemotionWorkerDeps) {}

  private resolveWorkerPath(): string {
    if (this.deps.workerPath) return this.deps.workerPath;
    const require = createRequire(import.meta.url);
    return require.resolve('@videostudio/remotion/render-worker');
  }

  render(options: RenderWorkerOptions): Promise<void> {
    const workerPath = this.resolveWorkerPath();
    const timeoutMs = this.deps.timeoutMs ?? 60 * 60_000;

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [workerPath], {
        cwd: this.deps.workerCwd,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, REMOTION_LOG_LEVEL: 'error' },
      });

      let stderr = '';
      let stdoutBuffer = '';
      let aborted = false;
      let paused = false;
      let settled = false;

      const killGroup = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          try {
            child.kill(signal);
          } catch {
            // ya no existe
          }
        }
      };

      const controls: ProcessControls = {
        pause() {
          if (paused) return;
          paused = true;
          killGroup('SIGSTOP');
        },
        resume() {
          if (!paused) return;
          paused = false;
          killGroup('SIGCONT');
        },
      };

      const onAbort = (): void => {
        aborted = true;
        if (paused) {
          paused = false;
          killGroup('SIGCONT');
        }
        killGroup('SIGTERM');
        setTimeout(() => killGroup('SIGKILL'), 3000).unref();
      };
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener('abort', onAbort, { once: true });

      const timeout = setTimeout(() => {
        killGroup('SIGKILL');
        if (!settled) {
          settled = true;
          reject(new Error(`El render de Remotion superó el tiempo máximo (${Math.round(timeoutMs / 60_000)} min).`));
        }
      }, timeoutMs);
      timeout.unref();

      child.on('error', (error) => {
        clearTimeout(timeout);
        options.signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(new Error(`No se pudo ejecutar el render de Remotion: ${error.message}`));
        }
      });

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split('\n');
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const event = JSON.parse(trimmed) as { type?: string; progress?: number };
            if (event.type === 'progress' && typeof event.progress === 'number') {
              options.onProgress(Math.max(0, Math.min(1, event.progress / 100)));
            }
          } catch {
            this.deps.logger.debug({ line: trimmed.slice(0, 240) }, 'render-worker: salida no JSON');
          }
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-32_000);
      });

      child.stdin.on('error', () => undefined);
      child.stdin.end(JSON.stringify(options.input));

      if (child.pid !== undefined) options.onSpawn?.(controls);

      child.on('close', (code) => {
        clearTimeout(timeout);
        options.signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        if (aborted) {
          resolve();
          return;
        }
        if (code === 0) {
          resolve();
          return;
        }
        const tail = stderr.trim().split('\n').slice(-4).join(' ') || 'sin salida';
        reject(new Error(`El render de Remotion terminó con código ${code ?? 'desconocido'}: ${tail}`));
      });
    });
  }
}
