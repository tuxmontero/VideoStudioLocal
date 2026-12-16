import { spawn } from 'node:child_process';
import type { EncoderLane, HardwareEncoder } from '@videostudio/shared';

export interface ProbeSummary {
  ok: number;
  total: number;
  elapsedSeconds: number;
}

export interface ParsedProbe {
  encoders: HardwareEncoder[];
  summary: ProbeSummary;
  ffmpegVersion: string | null;
}

/**
 * Convierte la salida NDJSON de `scripts/gpu-probe.sh --json` en datos tipados.
 *
 * Formato esperado (una línea por prueba):
 *   {"label":"h264_nvenc","status":"ok","error":""}
 *   {"label":"hevc_vaapi@/dev/dri/renderD129","status":"fail","error":"..."}
 *   {"summary":{"ok":4,"total":6,"elapsed_s":2,"ffmpeg":"/usr/bin/ffmpeg"}}
 *
 * Las pruebas de DECODIFICACIÓN (`decode_*`) se descartan: el planificador solo
 * reparte trabajo de codificación.
 */
export function parseProbeOutput(output: string): ParsedProbe {
  const encoders: HardwareEncoder[] = [];
  let summary: ProbeSummary | null = null;
  let ffmpegVersion: string | null = null;

  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('FFmpeg: ')) {
      ffmpegVersion = line.slice('FFmpeg: '.length).trim() || null;
      continue;
    }
    if (!line.startsWith('{')) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;

    const value = parsed as {
      label?: unknown;
      status?: unknown;
      error?: unknown;
      summary?: { ok?: unknown; total?: unknown; elapsed_s?: unknown };
    };

    if (value.summary) {
      const ok = Number(value.summary.ok ?? 0);
      const total = Number(value.summary.total ?? 0);
      const elapsed = Number(value.summary.elapsed_s ?? 0);
      summary = {
        ok: Number.isFinite(ok) ? ok : 0,
        total: Number.isFinite(total) ? total : 0,
        elapsedSeconds: Number.isFinite(elapsed) ? elapsed : 0,
      };
      continue;
    }

    if (typeof value.label !== 'string' || (value.status !== 'ok' && value.status !== 'fail')) {
      continue;
    }
    const lane = laneFromLabel(value.label);
    if (!lane) continue;

    const [encoder, device = ''] = value.label.split('@');
    const error = typeof value.error === 'string' && value.error.trim() ? value.error.trim() : null;
    encoders.push({
      encoder: encoder ?? value.label,
      device,
      lane,
      status: value.status,
      error,
    });
  }

  return {
    encoders,
    summary: summary ?? { ok: 0, total: 0, elapsedSeconds: 0 },
    ffmpegVersion,
  };
}

/** Deduce el carril a partir del nombre del encoder probado. */
export function laneFromLabel(label: string): EncoderLane | null {
  if (label.startsWith('decode_')) return null;
  if (label.includes('nvenc')) return 'nvenc';
  if (label.includes('_qsv')) return 'qsv';
  if (label.includes('_vaapi')) return 'vaapi';
  if (label.startsWith('lib')) return 'cpu';
  return null;
}

export interface ProbeRunOptions {
  probePath: string;
  ffmpegPath: string;
  timeoutMs?: number;
}

export interface ProbeRunResult extends ParsedProbe {
  raw: string;
}

/**
 * Ejecuta el script de sondeo dentro del contenedor. Es el mismo binario que usa
 * `make check-gpu`, así que no hay dos implementaciones que puedan divergir.
 */
export function runHardwareProbe(options: ProbeRunOptions): Promise<ProbeRunResult> {
  const timeoutMs = options.timeoutMs ?? 180_000;

  return new Promise((resolve, reject) => {
    const child = spawn(options.probePath, ['--json'], {
      env: { ...process.env, FFMPEG_PATH: options.ffmpegPath, PATH: process.env.PATH ?? '/usr/bin:/bin' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`El sondeo de hardware superó ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(
        new Error(
          `No se pudo ejecutar ${options.probePath}: ${error.message}. ` +
            'Comprueba GPU_PROBE_PATH y que la imagen incluya scripts/gpu-probe.sh.',
        ),
      );
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(`El sondeo terminó con código ${code ?? 'desconocido'}: ${stderr.trim() || 'sin salida'}`),
        );
        return;
      }
      resolve({ ...parseProbeOutput(stdout), raw: stdout });
    });
  });
}