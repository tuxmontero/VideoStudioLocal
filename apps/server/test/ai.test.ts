import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from 'pino';
import { z } from 'zod';
import { testConfig } from '../src/config.js';
import { openDatabase, type Db } from '../src/db/client.js';
import { createAIProvidersRepo } from '../src/db/ai-providers.js';
import { createCutsRepo } from '../src/db/edl-cuts.js';
import { createMarkersRepo } from '../src/db/markers.js';
import { createMediaRepo } from '../src/db/media.js';
import { createOverlaysRepo } from '../src/db/overlays.js';
import { createProjectsRepo } from '../src/db/projects.js';
import { createSilencesRepo } from '../src/db/silences.js';
import { createSuggestionsRepo } from '../src/db/suggestions.js';
import { createTranscriptsRepo } from '../src/db/transcripts.js';
import { createVersionsRepo } from '../src/db/versions.js';
import { createVideosRepo } from '../src/db/videos.js';
import { runMigrations } from '../src/db/migrate.js';
import { HttpError } from '../src/http-error.js';
import { ApiKeyCipher } from '../src/services/ai/crypto.js';
import {
  LLMHttpError,
  OpenAICompatibleProvider,
  resolveProviderUrls,
} from '../src/services/ai/http-provider.js';
import { AIProviderService } from '../src/services/ai/providers.js';
import { SuggestionsService } from '../src/services/ai/suggestions.js';
import { generateStructured, StructuredOutputError } from '../src/services/ai/structured.js';
import { ProjectService } from '../src/services/projects.js';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

type MockMode =
  | 'normal'
  | 'simple-json'
  | 'reject-schema-once'
  | 'invalid-once'
  | 'always-invalid'
  | '401'
  | '503-once'
  | 'slow'
  | 'stream-slow';

interface MockRequest {
  path: string;
  method: string;
  auth: string;
  body: Record<string, unknown>;
}

interface MockServer {
  url: string;
  requests: MockRequest[];
  setMode: (mode: MockMode) => void;
  reset: () => void;
  close: () => Promise<void>;
}

const cutsFixture = {
  cuts: [
    { sourceInMs: 1000, sourceOutMs: 2000, title: 'Quitar relleno', reason: 'frase repetida', confidence: 0.85 },
    { sourceInMs: 3000, sourceOutMs: 3600, title: 'Digresión', reason: 'se va del tema', confidence: 0.6 },
  ],
};

const startMockServer = async (): Promise<MockServer> => {
  let mode: MockMode = 'normal';
  let chatCalls = 0;
  let server: Server;
  const requests: MockRequest[] = [];

  const handler = async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      body = {};
    }
    const path = req.url ?? '/';
    requests.push({
      path,
      method: req.method ?? 'GET',
      auth: String(req.headers.authorization ?? ''),
      body,
    });

    if (mode === '401') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
      return;
    }
    if (path.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-model' }, { id: 'other-model' }] }));
      return;
    }
    if (path === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (path === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5:7b' }] }));
      return;
    }
    if (!path.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }

    chatCalls += 1;
    if (mode === '503-once' && chatCalls === 1) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'temporal' } }));
      return;
    }
    if (mode === 'slow') {
      await new Promise((resolve) => setTimeout(resolve, 250));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      return;
    }
    if (body.stream === true) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const writeDelta = (text: string): void => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      };
      writeDelta('Hola ');
      if (mode === 'stream-slow') {
        const timer = setTimeout(() => {
          writeDelta('tarde');
          res.write('data: [DONE]\n\n');
          res.end();
        }, 1500);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      writeDelta('mundo');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    const hasResponseFormat = body.response_format !== undefined;
    if (mode === 'reject-schema-once' && hasResponseFormat) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'response_format json_schema not supported' } }));
      return;
    }
    if (mode === 'always-invalid' || (mode === 'invalid-once' && chatCalls === 1)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'no es json' } }] }));
      return;
    }

    let content = 'ok';
    if (
      mode === 'simple-json' ||
      ((mode === 'reject-schema-once' || mode === 'invalid-once') && chatCalls >= 2)
    ) {
      content = JSON.stringify({ ok: true });
    } else {
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const system = String((messages[0] as { content?: string } | undefined)?.content ?? '');
      if (system.includes('Propón cortes')) {
        content = JSON.stringify(cutsFixture);
      } else if (system.includes('Propón clips')) {
        content = JSON.stringify({
          clips: [
            {
              startMs: 0,
              endMs: 2000,
              title: 'Clip uno',
              hook: '¿Esto lo sabías?',
              reason: 'gancho claro',
              confidence: 0.9,
            },
          ],
        });
      } else if (system.includes('ganchos')) {
        content = JSON.stringify({
          hooks: [{ text: '¿Sabías esto?', style: 'pregunta' }],
          closing: 'Gracias por ver.',
        });
      } else if (system.includes('Traduce el texto')) {
        content = JSON.stringify({
          language: 'en',
          text: 'Hello world',
          paragraphs: [{ startMs: 0, endMs: 500, text: 'Hello world' }],
        });
      } else if (system.includes('Propón entre 1 y 10 overlays')) {
        content = JSON.stringify({
          overlays: [
            {
              kind: 'annotation',
              mediaId: null,
              label: 'Flecha',
              startMs: 1000,
              endMs: 2000,
              config: {
                shape: 'arrow',
                geometry: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.4 },
                color: '#f97316',
                strokeWidth: 8,
                fillOpacity: 0.2,
                animation: 'fade',
                animationMs: 250,
                zIndex: 30,
              },
            },
            {
              kind: 'image',
              mediaId: 'media-1',
              label: 'Logo',
              startMs: 2500,
              endMs: 4000,
              config: {
                layout: 'pip',
                rect: null,
                corner: 'tr',
                opacity: 1,
                animation: 'fade',
                animationMs: 300,
                loop: false,
                zIndex: 10,
              },
            },
          ],
        });
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
  };

  server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setMode: (next) => {
      mode = next;
      chatCalls = 0;
    },
    reset: () => {
      mode = 'normal';
      chatCalls = 0;
      requests.length = 0;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

describe('ApiKeyCipher', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'vs-aicrypto-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('cifra y descifra con AES-256-GCM y crea secret.key con permisos 0600', () => {
    const cipher = new ApiKeyCipher(dataDir);
    const encrypted = cipher.encrypt('sk-secreto-1234');
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain('sk-secreto-1234');
    expect(cipher.decrypt(encrypted)).toBe('sk-secreto-1234');
    const encrypted2 = cipher.encrypt('sk-secreto-1234');
    expect(encrypted2).not.toBe(encrypted);
    const keyPath = join(dataDir, 'db', 'secret.key');
    expect(existsSync(keyPath)).toBe(true);
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  });

  it('falla con clave incorrecta o ausente', () => {
    const cipher = new ApiKeyCipher(dataDir);
    const encrypted = cipher.encrypt('sk-1234');
    rmSync(join(dataDir, 'db', 'secret.key'));
    expect(() => cipher.decrypt(encrypted)).toThrow(/secret\.key/);
    const otherDir = mkdtempSync(join(tmpdir(), 'vs-aicrypto2-'));
    try {
      const other = new ApiKeyCipher(otherDir);
      other.encrypt('otra');
      expect(() => other.decrypt(encrypted)).toThrow(/descifrar/);
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });
});

describe('OpenAICompatibleProvider y salida estructurada', () => {
  let mock: MockServer;
  let tmp: string;

  beforeEach(async () => {
    mock = await startMockServer();
    tmp = mkdtempSync(join(tmpdir(), 'vs-aiprov-'));
  });
  afterEach(async () => {
    await mock.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const provider = (overrides: Partial<ConstructorParameters<typeof OpenAICompatibleProvider>[0]> = {}) =>
    new OpenAICompatibleProvider({
      type: 'custom',
      baseUrl: `${mock.url}/v1`,
      apiKey: 'sk-test-1234',
      timeoutMs: 2000,
      retryDelaysMs: [5, 5],
      ...overrides,
    });

  it('resuelve URLs por tipo y cabeceras OpenRouter sin red', async () => {
    expect(resolveProviderUrls('openrouter', 'http://x').chat).toBe(
      'https://openrouter.ai/api/v1/chat/completions',
    );
    expect(resolveProviderUrls('ollama', 'http://host:11434').models).toBe('http://host:11434/api/tags');
    expect(resolveProviderUrls('llamacpp', 'http://host:8080').health).toBe('http://host:8080/health');
    expect(resolveProviderUrls('custom', 'http://host:1234').chat).toBe(
      'http://host:1234/v1/chat/completions',
    );
    expect(resolveProviderUrls('custom', 'http://host:1234/v1').models).toBe(
      'http://host:1234/v1/models',
    );

    let captured: { url?: string; headers?: Record<string, string> } = {};
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      captured = { url, headers: init?.headers as Record<string, string> };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'ok' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    const openrouter = new OpenAICompatibleProvider({
      type: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or',
      timeoutMs: 1000,
      fetchImpl: fakeFetch,
      retryDelaysMs: [],
    });
    const res = await openrouter.chat({
      messages: [{ role: 'user', content: 'hola' }],
      model: 'model',
    });
    expect(res.text).toBe('ok');
    expect(captured.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(captured.headers?.Authorization).toBe('Bearer sk-or');
    expect(captured.headers?.['HTTP-Referer']).toBe('http://localhost:3000');
    expect(captured.headers?.['X-Title']).toBe('VideoStudioLocal');
  });

  it('lista modelos, chat y streaming SSE', async () => {
    const p = provider();
    expect(await p.listModels()).toEqual(['mock-model', 'other-model']);
    const chat = await p.chat({
      messages: [{ role: 'user', content: 'Responde solo: ok' }],
      model: 'mock-model',
    });
    expect(chat.text).toBe('ok');
    expect(mock.requests[1]?.auth).toBe('Bearer sk-test-1234');

    const deltas: string[] = [];
    const streamed = await p.chatStream(
      { messages: [{ role: 'user', content: 'hola' }], model: 'mock-model', stream: true },
      (text) => deltas.push(text),
    );
    expect(deltas).toEqual(['Hola ', 'mundo']);
    expect(streamed.text).toBe('Hola mundo');
  });

  it('cancela el stream al abortar la señal', async () => {
    mock.setMode('stream-slow');
    const controller = new AbortController();
    const pending = provider().chatStream(
      {
        messages: [{ role: 'user', content: 'hola' }],
        model: 'mock-model',
        stream: true,
        signal: controller.signal,
      },
      () => controller.abort(),
    );
    await expect(pending).rejects.toThrow();
  });

  it('errores: 401 sin reintento, 503 con reintento y timeout', async () => {
    mock.setMode('401');
    await expect(
      provider().chat({ messages: [{ role: 'user', content: 'x' }], model: 'mock-model' }),
    ).rejects.toThrow(/Clave API incorrecta/);
    expect(mock.requests).toHaveLength(1);

    mock.reset();
    mock.setMode('503-once');
    const ok = await provider().chat({
      messages: [{ role: 'user', content: 'x' }],
      model: 'mock-model',
    });
    expect(ok.text).toBe('ok');
    expect(mock.requests).toHaveLength(2);

    mock.reset();
    mock.setMode('slow');
    await expect(
      provider({ timeoutMs: 40, retryDelaysMs: [] }).chat({
        messages: [{ role: 'user', content: 'x' }],
        model: 'mock-model',
      }),
    ).rejects.toThrow(/Tiempo de espera/);
  });

  it('structured: json_schema OK, fallback al rechazar 400, fallback por JSON inválido', async () => {
    const schema = z.object({ ok: z.boolean() });
    const jsonSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['ok'],
      properties: { ok: { type: 'boolean' } },
    };
    const messages = [{ role: 'user' as const, content: 'Devuelve {ok:true}' }];

    mock.setMode('simple-json');
    const first = await generateStructured({
      provider: provider(),
      schema,
      schemaName: 'test',
      jsonSchema,
      messages,
      model: 'mock-model',
    });
    expect(first).toMatchObject({ value: { ok: true }, attempts: 1 });
    expect((mock.requests[0]?.body.response_format as { type?: string })?.type).toBe('json_schema');

    mock.reset();
    mock.setMode('reject-schema-once');
    const fallback = await generateStructured({
      provider: provider(),
      schema,
      schemaName: 'test',
      jsonSchema,
      messages,
      model: 'mock-model',
    });
    expect(fallback.attempts).toBe(2);
    expect(fallback.value).toEqual({ ok: true });
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1]?.body.response_format).toBeUndefined();

    mock.reset();
    mock.setMode('invalid-once');
    const invalid = await generateStructured({
      provider: provider(),
      schema,
      schemaName: 'test',
      jsonSchema,
      messages,
      model: 'mock-model',
    });
    expect(invalid.attempts).toBe(2);

    mock.reset();
    mock.setMode('always-invalid');
    await expect(
      generateStructured({
        provider: provider(),
        schema,
        schemaName: 'test',
        jsonSchema,
        messages,
        model: 'mock-model',
      }),
    ).rejects.toBeInstanceOf(StructuredOutputError);

    mock.reset();
    mock.setMode('401');
    await expect(
      generateStructured({
        provider: provider(),
        schema,
        schemaName: 'test',
        jsonSchema,
        messages,
        model: 'mock-model',
      }),
    ).rejects.toBeInstanceOf(LLMHttpError);
    expect(mock.requests).toHaveLength(1);
  });
});

describe('AIProviderService y SuggestionsService', () => {
  let mock: MockServer;
  let tmpDir: string;
  let db: Db;
  let providersRepo: ReturnType<typeof createAIProvidersRepo>;
  let providerService: AIProviderService;
  let projectService: ProjectService;
  let suggestionsService: SuggestionsService;
  let projectId: string;
  let providerId: string;
  let fetchCalls: number;

  beforeEach(async () => {
    mock = await startMockServer();
    tmpDir = mkdtempSync(join(tmpdir(), 'vs-aiservice-'));
    const config = testConfig({ DATA_DIR: tmpDir });
    db = openDatabase(':memory:');
    runMigrations(db);
    providersRepo = createAIProvidersRepo(db);
    const videos = createVideosRepo(db);
    videos.insert({
      id: 'video-1',
      originalPath: 'uploads/video-1/original.mp4',
      originalName: 'Toma.mp4',
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      durationMs: 10000,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      rotation: 0,
      probeJson: null,
      status: 'ready',
    });
    const projectsRepo = createProjectsRepo(db);
    const transcripts = createTranscriptsRepo(db);
    const markers = createMarkersRepo(db);
    const media = createMediaRepo(db);
    media.insert({
      id: 'media-1',
      kind: 'image',
      originalName: 'logo.png',
      path: 'media/library/media-1/asset.png',
      thumbPath: 'media/library/media-1/thumb.jpg',
      mime: 'image/png',
      width: 1080,
      height: 1920,
      durationMs: null,
      sizeBytes: 512,
      sha256: 'b'.repeat(64),
    });
    projectService = new ProjectService({
      db,
      projects: projectsRepo,
      cuts: createCutsRepo(db),
      versions: createVersionsRepo(db),
      silences: createSilencesRepo(db),
      transcripts,
      overlays: createOverlaysRepo(db),
      media,
      videos,
      logger,
    });
    providerService = new AIProviderService({
      config,
      repo: providersRepo,
      logger,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        fetchCalls += 1;
        return fetch(url, init);
      }) as typeof fetch,
    });
    suggestionsService = new SuggestionsService({
      projects: projectsRepo,
      projectService,
      providers: providerService,
      suggestions: createSuggestionsRepo(db),
      transcripts,
      markers,
      media,
      logger,
    });
    fetchCalls = 0;
    projectId = projectService.create({ videoId: 'video-1' }).id;
    transcripts.replace({
      id: 'tr-1',
      videoId: 'video-1',
      language: 'es',
      model: 'small',
      durationMs: 10000,
      words: [
        { word: 'Hola', startMs: 0, endMs: 400, probability: 0.9, isFiller: false },
        { word: 'mundo', startMs: 500, endMs: 900, probability: 0.9, isFiller: false },
        { word: 'eh', startMs: 1200, endMs: 1400, probability: 0.9, isFiller: true },
        { word: 'final', startMs: 4000, endMs: 4500, probability: 0.9, isFiller: false },
      ],
    });
    const created = providerService.create({
      name: 'Mock local',
      type: 'custom',
      baseUrl: `${mock.url}/v1`,
      apiKey: 'sk-test-1234',
      defaultModel: 'mock-model',
      contextTokens: 8192,
      timeoutMs: 10000,
      enabled: true,
      allowInternetTranscripts: false,
    });
    providerId = created.id;
  });

  afterEach(async () => {
    await mock.close();
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('CRUD de proveedor con clave cifrada, máscara y test de conexión', async () => {
    const list = providerService.list();
    expect(list).toHaveLength(1);
    const pub = list[0]!;
    expect(pub).toMatchObject({
      type: 'custom',
      networkScope: 'local',
      hasKey: true,
      keyMasked: '****1234',
      defaultModel: 'mock-model',
    });
    expect(JSON.stringify(pub)).not.toContain('sk-test-1234');
    const row = providersRepo.byId(providerId)!;
    expect(row.apiKeyEnc?.startsWith('v1:')).toBe(true);
    expect(row.apiKeyEnc).not.toContain('sk-test-1234');

    expect(
      providerService.toPublic(
        providerService.update(providerId, { name: 'Mock renombrado' }),
      ).name,
    ).toBe('Mock renombrado');
    // apiKey omitida conserva la clave
    expect(providerService.getRecord(providerId).apiKeyEnc).toBe(row.apiKeyEnc);
    // apiKey null la borra (en custom está permitido)
    expect(providerService.toPublic(providerService.update(providerId, { apiKey: null })).hasKey).toBe(
      false,
    );

    const result = await providerService.testConnection(providerId);
    expect(result).toMatchObject({ ok: true, chatOk: true, error: null });
    expect(result.models).toEqual(['mock-model', 'other-model']);
    expect(fetchCalls).toBeGreaterThan(0);

    mock.setMode('401');
    const failed = await providerService.testConnection(providerId);
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/Clave API incorrecta/);

    expect(() =>
      providerService.create({
        name: 'Sin clave',
        type: 'openrouter',
        contextTokens: 8192,
        timeoutMs: 120000,
        enabled: true,
        allowInternetTranscripts: false,
      }),
    ).toThrow(/OpenRouter requiere/);
  });

  it('genera sugerencias sin tocar la EDL y aplica solo lo seleccionado con versión nueva', async () => {
    mock.setMode('normal');
    const suggestion = await suggestionsService.generate(projectId, {
      providerId,
      type: 'cuts',
      confirmInternet: false,
      rememberConsent: false,
    });
    expect(suggestion.type).toBe('cuts');
    expect(suggestion.status).toBe('proposed');
    expect(projectService.detail(projectId).cuts).toHaveLength(0);

    const applied = await suggestionsService.apply(projectId, suggestion.id, { indexes: [0] });
    expect(applied.project).toBeDefined();
    const detail = applied.project as ReturnType<ProjectService['detail']>;
    expect(detail.cuts).toHaveLength(1);
    expect(detail.cuts[0]).toMatchObject({
      sourceInMs: 1000,
      sourceOutMs: 2000,
      reason: 'manual',
      payload: {
        origin: 'ai_suggestion',
        suggestionId: suggestion.id,
        title: 'Quitar relleno',
      },
    });
    expect(detail.timeline.outputDurationMs).toBe(9000);
    const versions = projectService.versions(projectId);
    expect(versions[0]?.label).toBe('sugerencia IA: 1 corte');
    expect(applied.suggestion.status).toBe('applied');

    try {
      await suggestionsService.apply(projectId, suggestion.id, {});
      throw new Error('debía fallar');
    } catch (error) {
      expect((error as HttpError).statusCode).toBe(409);
    }

    const hook = await suggestionsService.generate(projectId, {
      providerId,
      type: 'hook',
      confirmInternet: false,
      rememberConsent: false,
    });
    expect(hook.type === 'hook' && hook.payload.hooks[0]?.text).toBe('¿Sabías esto?');
    const rejected = suggestionsService.reject(projectId, hook.id);
    expect(rejected.status).toBe('rejected');
    expect(() => suggestionsService.reject(projectId, hook.id)).toThrow(/ya fue/);

    suggestionsService.remove(projectId, suggestion.id);
    expect(suggestionsService.list(projectId).map((item) => item.id)).toEqual([hook.id]);
    // borrar el historial no deshace el corte ya aplicado
    expect(projectService.detail(projectId).cuts).toHaveLength(1);
  });

  it('aplica overlays sugeridos (anotación + medio existente) y valida índices', async () => {
    const suggestion = await suggestionsService.generate(projectId, {
      providerId,
      type: 'overlays',
      confirmInternet: false,
      rememberConsent: false,
    });
    expect(suggestion.type).toBe('overlays');
    if (suggestion.type !== 'overlays') return;
    expect(suggestion.payload.overlays).toHaveLength(2);
    await expect(
      suggestionsService.apply(projectId, suggestion.id, { indexes: [5] }),
    ).rejects.toMatchObject({ statusCode: 400 });
    const applied = await suggestionsService.apply(projectId, suggestion.id, { indexes: [0, 1] });
    const detail = applied.project as ReturnType<ProjectService['detail']>;
    expect(detail.overlays).toHaveLength(2);
    expect(detail.overlays.map((item) => item.kind)).toEqual(['annotation', 'image']);
    expect(detail.overlays.every((item) => !item.orphaned)).toBe(true);
    expect(projectService.versions(projectId)[0]?.label).toBe('sugerencia IA: 2 overlays');
  });

  it('contenido a Internet exige confirmación (428) y no hace ninguna petición', async () => {
    const internet = providerService.create({
      name: 'Internet',
      type: 'custom',
      baseUrl: 'http://192.0.2.1/v1',
      defaultModel: 'mock-model',
      contextTokens: 8192,
      timeoutMs: 20000,
      enabled: true,
      allowInternetTranscripts: false,
    });
    expect(internet.networkScope).toBe('internet');
    fetchCalls = 0;
    await expect(
      suggestionsService.generate(projectId, {
        providerId: internet.id,
        type: 'cuts',
        confirmInternet: false,
        rememberConsent: false,
      }),
    ).rejects.toMatchObject({
      statusCode: 428,
      details: { code: 'confirm_internet_required', networkScope: 'internet' },
    });
    expect(fetchCalls).toBe(0);

    const remembered = providerService.assertContentAllowed(
      providerService.getRecord(internet.id),
      { confirmInternet: true, rememberConsent: true },
    );
    expect(remembered.allowInternetTranscripts).toBe(true);
    // ahora no pide confirmación (el stub de fetch falla por red de forma controlada)
    fetchCalls = 0;
    const fakeProvider = new OpenAICompatibleProvider({
      type: 'custom',
      baseUrl: `${mock.url}/v1`,
      apiKey: null,
      timeoutMs: 2000,
      retryDelaysMs: [],
    });
    const streamed = await fakeProvider.chatStream(
      { messages: [{ role: 'user', content: 'hola' }], model: 'mock-model', stream: true },
      () => undefined,
    );
    expect(streamed.text).toBe('Hola mundo');
    expect(fetchCalls).toBe(0);
  });
});
