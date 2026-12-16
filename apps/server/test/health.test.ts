import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { testConfig } from '../src/config.js';
import { HealthResponseSchema } from '@videostudio/shared';

let ctx: AppContext | null = null;

function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vs-test-'));
  for (const sub of ['db', 'uploads', 'media', 'proxies', 'temp', 'exports', 'watch']) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
  return dir;
}

afterEach(async () => {
  if (ctx) {
    await ctx.app.close();
    ctx = null;
  }
});

describe('GET /api/health', () => {
  it('responde con el contrato compartido', async () => {
    const dataDir = makeDataDir();
    ctx = await buildApp({
      config: testConfig({ DATA_DIR: dataDir, FFMPEG_PATH: '/bin/true', FFPROBE_PATH: '/bin/true' }),
    });

    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);

    const body = HealthResponseSchema.parse(response.json());
    expect(body.checks.database.status).toBe('ok');
    expect(body.checks.dataDir.status).toBe('ok');
  });

  it('marca FFmpeg como fallo si la ruta no existe', async () => {
    const dataDir = makeDataDir();
    ctx = await buildApp({
      config: testConfig({
        DATA_DIR: dataDir,
        FFMPEG_PATH: join(dataDir, 'no-existe-ffmpeg'),
      }),
    });

    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    const body = HealthResponseSchema.parse(response.json());
    expect(body.ok).toBe(false);
    expect(body.checks.ffmpeg.status).toBe('fail');
  });
});

describe('SSE', () => {
  it('emite cabeceras de event-stream', async () => {
    const dataDir = makeDataDir();
    ctx = await buildApp({ config: testConfig({ DATA_DIR: dataDir }) });

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/events/sse',
      payloadAsStream: true,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    response.stream().destroy();
  });
});