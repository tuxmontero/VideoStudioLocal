import type { FastifyInstance } from 'fastify';
import { access, constants } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HealthResponseSchema, type HealthCheck } from '@videostudio/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';

const execFileAsync = promisify(execFile);

interface HealthDeps {
  config: Config;
  db: Db;
  startedAt: number;
}

// Caché por ruta: el resultado de FFmpeg depende del binario configurado.
const ffmpegCache = new Map<string, { at: number; check: HealthCheck }>();

async function checkFfmpeg(config: Config): Promise<HealthCheck> {
  const cached = ffmpegCache.get(config.FFMPEG_PATH);
  if (cached && Date.now() - cached.at < 60_000) return cached.check;

  let check: HealthCheck;
  try {
    await access(config.FFMPEG_PATH, constants.X_OK);
  } catch {
    check = {
      status: 'fail',
      detail: config.FFMPEG_PATH,
      error: 'FFmpeg no está en la ruta configurada o no es ejecutable.',
    };
    ffmpegCache.set(config.FFMPEG_PATH, { at: Date.now(), check });
    return check;
  }

  try {
    const { stdout } = await execFileAsync(config.FFMPEG_PATH, ['-hide_banner', '-version'], {
      timeout: 3000,
    });
    const firstLine = stdout.split('\n')[0] ?? 'ffmpeg';
    check = { status: 'ok', detail: firstLine.trim() };
  } catch (error) {
    check = { status: 'warn', detail: config.FFMPEG_PATH, error: String(error) };
  }

  ffmpegCache.set(config.FFMPEG_PATH, { at: Date.now(), check });
  return check;
}

async function checkWhisper(config: Config): Promise<HealthCheck> {
  try {
    const response = await fetch(new URL('/health', config.WHISPER_URL), {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      return { status: 'warn', detail: config.WHISPER_URL, error: `HTTP ${response.status}` };
    }
    return { status: 'ok', detail: config.WHISPER_URL };
  } catch {
    return {
      status: 'unknown',
      detail: config.WHISPER_URL,
      error: 'Sin respuesta del worker de transcripción.',
    };
  }
}

export function registerHealthRoute(app: FastifyInstance, deps: HealthDeps): void {
  app.get('/api/health', async () => {
    const { config, db, startedAt } = deps;

    let database: HealthCheck;
    try {
      db.prepare('SELECT 1').get();
      const migrations = db
        .prepare('SELECT COUNT(*) AS total FROM __migrations')
        .get() as { total: number } | undefined;
      database = { status: 'ok', detail: `${migrations?.total ?? 0} migraciones` };
    } catch (error) {
      database = { status: 'fail', error: String(error) };
    }

    let dataDir: HealthCheck;
    try {
      await access(config.DATA_DIR, constants.W_OK);
      dataDir = { status: 'ok', detail: config.DATA_DIR };
    } catch {
      dataDir = {
        status: 'fail',
        detail: config.DATA_DIR,
        error: 'El directorio de datos no existe o no es escribible.',
      };
    }

    const [ffmpeg, whisper] = await Promise.all([
      checkFfmpeg(config),
      checkWhisper(config),
    ]);

    const checks = { database, ffmpeg, dataDir, whisper };
    const ok =
      database.status === 'ok' && ffmpeg.status === 'ok' && dataDir.status === 'ok';

    return HealthResponseSchema.parse({
      ok,
      version: config.APP_VERSION,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      checks,
    });
  });
}