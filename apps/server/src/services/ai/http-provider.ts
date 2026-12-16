import type {
  AIProviderType,
  LLMChatRequest,
  LLMChatResponse,
  LLMHealth,
  LLMProvider,
} from '@videostudio/shared';
import { OPENROUTER_BASE_URL } from '@videostudio/shared';

export class LLMHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly bodyText: string,
    message: string,
  ) {
    super(message);
    this.name = 'LLMHttpError';
  }
}

interface ProviderOptions {
  type: AIProviderType;
  baseUrl: string;
  apiKey: string | null;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  retryDelaysMs?: number[];
}

const trimSlash = (value: string): string => value.replace(/\/+$/, '');

/** Normaliza la URL base según el tipo de proveedor. */
export function resolveProviderUrls(type: AIProviderType, baseUrl: string): {
  root: string;
  chat: string;
  models: string;
  health: string;
} {
  if (type === 'openrouter') {
    return {
      root: OPENROUTER_BASE_URL,
      chat: `${OPENROUTER_BASE_URL}/chat/completions`,
      models: `${OPENROUTER_BASE_URL}/models`,
      health: `${OPENROUTER_BASE_URL}/models`,
    };
  }
  const root = trimSlash(baseUrl);
  if (type === 'ollama') {
    return {
      root,
      chat: `${root}/v1/chat/completions`,
      models: `${root}/api/tags`,
      health: `${root}/api/tags`,
    };
  }
  if (type === 'llamacpp') {
    return {
      root,
      chat: `${root}/v1/chat/completions`,
      models: `${root}/v1/models`,
      health: `${root}/health`,
    };
  }
  const base = root.endsWith('/v1') ? root : `${root}/v1`;
  return {
    root: base,
    chat: `${base}/chat/completions`,
    models: `${base}/models`,
    health: `${base}/models`,
  };
}

const isRetryableStatus = (status: number): boolean => status === 429 || status >= 500;

const trimBody = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 300);

function describeHttpError(status: number, bodyText: string, type: AIProviderType, url: string): string {
  const detail = trimBody(bodyText);
  if (status === 401 || status === 403) {
    return `Clave API incorrecta o ausente (HTTP ${status}). Revisa la clave del proveedor${type === 'openrouter' ? ' OpenRouter' : ''}.`;
  }
  if (status === 404) {
    if (/model/i.test(detail)) {
      return `Modelo no encontrado (HTTP 404): ${detail || 'revisa el nombre del modelo'}.`;
    }
    return `Endpoint no encontrado (HTTP 404) en ${url}. Revisa la URL base del proveedor.`;
  }
  if (status === 429) {
    return `El proveedor limita las peticiones (HTTP 429). Espera un poco e inténtalo de nuevo.${detail ? ` ${detail}` : ''}`;
  }
  if (status >= 500) {
    return `El proveedor falló (HTTP ${status}).${detail ? ` ${detail}` : ''}`;
  }
  return `El proveedor rechazó la petición (HTTP ${status}).${detail ? ` ${detail}` : ''}`;
}

function describeNetworkError(error: unknown, url: string): string {
  if (error instanceof LLMHttpError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  const cause = (error as { cause?: { code?: string } })?.cause;
  const code = cause?.code ?? '';
  if (code === 'ECONNREFUSED' || /ECONNREFUSED/.test(message)) {
    return `No se pudo conectar con ${url}: conexión rechazada. ¿Está el servidor arrancado y escuchando en 0.0.0.0?`;
  }
  if (code === 'ENOTFOUND') {
    return `No se encontró el host de ${url}. Revisa la URL o la red.`;
  }
  if (code === 'ETIMEDOUT' || /timeout/i.test(message)) {
    return `Tiempo de espera agotado conectando con ${url}.`;
  }
  return `Error de red con ${url}: ${message}`;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Proveedor genérico OpenAI-compatible con timeouts, reintentos y streaming. */
export class OpenAICompatibleProvider implements LLMProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly retryDelaysMs: number[];
  private readonly urls: ReturnType<typeof resolveProviderUrls>;

  constructor(private readonly options: ProviderOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.retryDelaysMs = options.retryDelaysMs ?? [500, 1000];
    this.urls = resolveProviderUrls(options.type, options.baseUrl);
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.options.apiKey) headers.Authorization = `Bearer ${this.options.apiKey}`;
    if (this.options.type === 'openrouter') {
      headers['HTTP-Referer'] = 'http://localhost:3000';
      headers['X-Title'] = 'VideoStudioLocal';
    }
    return headers;
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<Response> {
    const maxAttempts = this.retryDelaysMs.length + 1;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal?.aborted) throw new Error('Petición cancelada.');
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
      timeout.unref?.();
      try {
        const response = await this.fetchImpl(url, { ...init, signal: controller.signal });
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        if (response.ok) return response;
        const bodyText = await response.text().catch(() => '');
        if (isRetryableStatus(response.status) && attempt < maxAttempts - 1) {
          lastError = new LLMHttpError(
            response.status,
            bodyText,
            describeHttpError(response.status, bodyText, this.options.type, url),
          );
          await sleep(this.retryDelaysMs[attempt] ?? 1000);
          continue;
        }
        throw new LLMHttpError(
          response.status,
          bodyText,
          describeHttpError(response.status, bodyText, this.options.type, url),
        );
      } catch (error) {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) throw new Error('Petición cancelada.');
        if (error instanceof LLMHttpError) throw error;
        const isTimeout = controller.signal.aborted;
        lastError = isTimeout
          ? new Error(
              `Tiempo de espera agotado tras ${Math.round(this.options.timeoutMs / 1000)} s.`,
            )
          : error;
        if (attempt < maxAttempts - 1) {
          if (isTimeout) {
            lastError = new Error(
              `Tiempo de espera agotado tras ${Math.round(this.options.timeoutMs / 1000)} s.`,
            );
          }
          await sleep(this.retryDelaysMs[attempt] ?? 1000);
          continue;
        }
        if (lastError instanceof Error && /Tiempo de espera/.test(lastError.message)) {
          throw lastError;
        }
        throw new Error(describeNetworkError(lastError, url));
      }
    }
    throw new Error(describeNetworkError(lastError, this.urls.root));
  }

  async listModels(): Promise<string[]> {
    const response = await this.fetchWithRetry(
      this.urls.models,
      { method: 'GET', headers: this.headers() },
    );
    const json = (await response.json()) as Record<string, unknown>;
    if (this.options.type === 'ollama') {
      const models = Array.isArray(json.models) ? json.models : [];
      return models
        .map((item) => (item as { name?: string }).name)
        .filter((name): name is string => typeof name === 'string' && name.length > 0)
        .sort();
    }
    const data = Array.isArray(json.data) ? json.data : [];
    return data
      .map((item) => (item as { id?: string }).id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .sort();
  }

  async health(): Promise<LLMHealth> {
    const started = Date.now();
    try {
      if (this.options.type === 'llamacpp') {
        const response = await this.fetchWithRetry(this.urls.health, {
          method: 'GET',
          headers: this.headers(),
        });
        await response.body?.cancel().catch(() => undefined);
      } else {
        await this.listModels();
      }
      return { ok: true, latencyMs: Date.now() - started };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async chat(req: LLMChatRequest): Promise<LLMChatResponse> {
    const body: Record<string, unknown> = {
      model: req.model ?? '',
      messages: req.messages,
      stream: false,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
    if (req.jsonSchema !== undefined) {
      body.response_format = { type: 'json_schema', json_schema: req.jsonSchema };
    }
    const response = await this.fetchWithRetry(
      this.urls.chat,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      },
      req.signal,
    );
    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = json.choices?.[0]?.message?.content;
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((part) => part.text ?? '').join('')
          : '';
    return {
      text,
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
          }
        : undefined,
    };
  }

  async chatStream(
    req: LLMChatRequest,
    onDelta: (text: string) => void,
  ): Promise<LLMChatResponse> {
    const body: Record<string, unknown> = {
      model: req.model ?? '',
      messages: req.messages,
      stream: true,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;

    const response = await this.fetchWithRetry(
      this.urls.chat,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json', accept: 'text/event-stream' }),
        body: JSON.stringify(body),
      },
      req.signal,
    );
    if (!response.body) throw new Error('El proveedor no devolvió stream.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let usage: LLMChatResponse['usage'];
    const onAbort = (): void => {
      void reader.cancel().catch(() => undefined);
    };
    if (req.signal?.aborted) onAbort();
    else req.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      for (;;) {
        if (req.signal?.aborted) throw new Error('Petición cancelada.');
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf('\n');
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let chunk: {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          try {
            chunk = JSON.parse(payload) as typeof chunk;
          } catch {
            continue;
          }
          const delta = chunk.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            text += delta;
            onDelta(delta);
          }
          if (chunk.usage) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens,
              completionTokens: chunk.usage.completion_tokens,
            };
          }
        }
      }
    } finally {
      req.signal?.removeEventListener('abort', onAbort);
      await reader.cancel().catch(() => undefined);
    }
    return { text, usage };
  }
}
