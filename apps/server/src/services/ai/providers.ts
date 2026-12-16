import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  AIProviderSchema,
  CreateProviderBodySchema,
  DEFAULT_BASE_URLS,
  OPENROUTER_BASE_URL,
  UpdateProviderBodySchema,
  classifyNetworkScope,
  maskApiKey,
  type AIProvider,
  type CreateProviderBody,
  type LLMProvider,
  type NetworkScope,
  type ProviderTestResult,
  type UpdateProviderBody,
} from '@videostudio/shared';
import type { Config } from '../../config.js';
import type { AIProviderRecord, AIProvidersRepo } from '../../db/ai-providers.js';
import { HttpError } from '../../http-error.js';
import { ApiKeyCipher } from './crypto.js';
import { OpenAICompatibleProvider } from './http-provider.js';

interface ProvidersDeps {
  config: Config;
  repo: AIProvidersRepo;
  logger: Logger;
  cipher?: ApiKeyCipher;
  fetchImpl?: typeof fetch;
}

const normalizeBaseUrl = (value: string): string => value.trim().replace(/\/+$/, '');

/** Servicio de proveedores de IA: CRUD, secreto cifrado, test y alcance de red. */
export class AIProviderService {
  private readonly cipher: ApiKeyCipher;

  constructor(private readonly deps: ProvidersDeps) {
    this.cipher = deps.cipher ?? new ApiKeyCipher(deps.config.DATA_DIR);
  }

  toPublic(record: AIProviderRecord): AIProvider {
    let networkScope: NetworkScope = 'internet';
    try {
      networkScope = classifyNetworkScope(record.baseUrl);
    } catch {
      networkScope = 'internet';
    }
    return AIProviderSchema.parse({
      id: record.id,
      name: record.name,
      type: record.type,
      baseUrl: record.baseUrl,
      networkScope,
      hasKey: Boolean(record.apiKeyEnc),
      keyMasked: record.keyMasked,
      defaultModel: record.defaultModel,
      contextTokens: record.contextTokens,
      timeoutMs: record.timeoutMs,
      enabled: record.enabled,
      allowInternetTranscripts: record.allowInternetTranscripts,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }

  list(): AIProvider[] {
    return this.deps.repo.list().map((record) => this.toPublic(record));
  }

  getRecord(id: string): AIProviderRecord {
    const record = this.deps.repo.byId(id);
    if (!record) throw new HttpError(404, 'Proveedor no encontrado.');
    return record;
  }

  getPublic(id: string): AIProvider {
    return this.toPublic(this.getRecord(id));
  }

  private resolveBaseUrl(type: AIProviderRecord['type'], requested?: string): string {
    if (type === 'openrouter') return OPENROUTER_BASE_URL;
    const candidate = normalizeBaseUrl(requested ?? DEFAULT_BASE_URLS[type] ?? '');
    if (!candidate) throw new HttpError(400, 'Indica la URL base del proveedor.');
    try {
      classifyNetworkScope(candidate);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    return candidate;
  }

  create(input: CreateProviderBody): AIProvider {
    const body = CreateProviderBodySchema.parse(input);
    const baseUrl = this.resolveBaseUrl(body.type, body.baseUrl);
    const key = body.apiKey?.trim() ? body.apiKey.trim() : null;
    if (body.type === 'openrouter' && !key) {
      throw new HttpError(400, 'OpenRouter requiere una clave API.');
    }
    const record = this.deps.repo.insert({
      id: randomUUID(),
      name: body.name.trim(),
      type: body.type,
      baseUrl,
      apiKeyEnc: key ? this.cipher.encrypt(key) : null,
      keyMasked: key ? maskApiKey(key) : null,
      defaultModel: body.defaultModel?.trim() || null,
      contextTokens: body.contextTokens,
      timeoutMs: body.timeoutMs,
      enabled: body.enabled,
      allowInternetTranscripts: body.allowInternetTranscripts,
    });
    this.deps.logger.info(
      { providerId: record.id, type: record.type, networkScope: this.toPublic(record).networkScope },
      'proveedor de IA creado',
    );
    return this.toPublic(record);
  }

  update(id: string, input: UpdateProviderBody): AIProvider {
    const body = UpdateProviderBodySchema.parse(input);
    const existing = this.getRecord(id);
    const baseUrl =
      body.baseUrl !== undefined
        ? this.resolveBaseUrl(existing.type, body.baseUrl)
        : existing.baseUrl;

    let apiKeyEnc = existing.apiKeyEnc;
    let keyMasked = existing.keyMasked;
    if (body.apiKey !== undefined) {
      if (body.apiKey === null || body.apiKey.trim() === '') {
        if (existing.type === 'openrouter') {
          throw new HttpError(400, 'OpenRouter requiere una clave API.');
        }
        apiKeyEnc = null;
        keyMasked = null;
      } else {
        const key = body.apiKey.trim();
        apiKeyEnc = this.cipher.encrypt(key);
        keyMasked = maskApiKey(key);
      }
    }
    if (existing.type === 'openrouter' && !apiKeyEnc) {
      throw new HttpError(400, 'OpenRouter requiere una clave API.');
    }

    const updated = this.deps.repo.update(id, {
      name: body.name?.trim(),
      baseUrl,
      apiKeyEnc,
      keyMasked,
      defaultModel:
        body.defaultModel === undefined ? undefined : body.defaultModel?.trim() || null,
      contextTokens: body.contextTokens,
      timeoutMs: body.timeoutMs,
      enabled: body.enabled,
      allowInternetTranscripts: body.allowInternetTranscripts,
    });
    if (!updated) throw new HttpError(404, 'Proveedor no encontrado.');
    return this.toPublic(updated);
  }

  remove(id: string): void {
    if (!this.deps.repo.delete(id)) throw new HttpError(404, 'Proveedor no encontrado.');
    this.deps.logger.info({ providerId: id }, 'proveedor de IA borrado');
  }

  private resolveKey(record: AIProviderRecord): string | null {
    if (!record.apiKeyEnc) return null;
    try {
      return this.cipher.decrypt(record.apiKeyEnc);
    } catch (error) {
      throw new HttpError(422, error instanceof Error ? error.message : String(error));
    }
  }

  buildProvider(record: AIProviderRecord): LLMProvider {
    const apiKey = this.resolveKey(record);
    return new OpenAICompatibleProvider({
      type: record.type,
      baseUrl: record.baseUrl,
      apiKey,
      timeoutMs: record.timeoutMs,
      fetchImpl: this.deps.fetchImpl,
    });
  }

  async testConnection(id: string): Promise<ProviderTestResult> {
    const record = this.getRecord(id);
    const started = Date.now();
    let models: string[] = [];
    let chatOk = false;
    try {
      const provider = this.buildProvider(record);
      models = await provider.listModels();
      const model = record.defaultModel ?? models[0] ?? '';
      if (!model) {
        throw new Error('El proveedor no devolvió modelos; configura un modelo por defecto.');
      }
      await provider.chat({
        messages: [{ role: 'user', content: 'Responde solo: ok' }],
        model,
        maxTokens: 8,
        temperature: 0,
      });
      chatOk = true;
      const result: ProviderTestResult = {
        ok: true,
        latencyMs: Date.now() - started,
        models,
        chatOk,
        error: null,
      };
      this.deps.logger.info({ providerId: id, ok: true, latencyMs: result.latencyMs }, 'test de proveedor');
      return result;
    } catch (error) {
      const result: ProviderTestResult = {
        ok: false,
        latencyMs: Date.now() - started,
        models,
        chatOk,
        error: error instanceof Error ? error.message : String(error),
      };
      this.deps.logger.info(
        { providerId: id, ok: false, latencyMs: result.latencyMs },
        'test de proveedor fallido',
      );
      return result;
    }
  }

  async listModels(id: string): Promise<string[]> {
    const record = this.getRecord(id);
    try {
      return await this.buildProvider(record).listModels();
    } catch (error) {
      throw new HttpError(502, error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Comprueba el consentimiento para enviar contenido del proyecto a Internet.
   * Si falta, lanza 428 sin hacer ninguna petición saliente.
   */
  assertContentAllowed(
    record: AIProviderRecord,
    options: { confirmInternet?: boolean; rememberConsent?: boolean },
  ): AIProviderRecord {
    const scope = classifyNetworkScope(record.baseUrl);
    if (scope !== 'internet') return record;
    if (!record.allowInternetTranscripts && !options.confirmInternet) {
      throw new HttpError(
        428,
        `El proveedor "${record.name}" usa Internet (${record.baseUrl}). Confirma explícitamente que quieres enviar contenido del proyecto.`,
        {
          code: 'confirm_internet_required',
          providerId: record.id,
          networkScope: 'internet',
        },
      );
    }
    if (!record.allowInternetTranscripts && options.confirmInternet && options.rememberConsent) {
      const updated = this.deps.repo.update(record.id, { allowInternetTranscripts: true });
      if (updated) {
        this.deps.logger.info({ providerId: record.id }, 'consentimiento Internet recordado');
        return updated;
      }
    }
    return record;
  }

  /** Prepara un chat/asistente: proveedor habilitado, consentimiento y modelo. */
  prepareContentChat(
    id: string,
    options: { model?: string; confirmInternet?: boolean; rememberConsent?: boolean },
  ): { record: AIProviderRecord; provider: LLMProvider; model: string } {
    let record = this.getRecord(id);
    if (!record.enabled) throw new HttpError(409, 'El proveedor está desactivado.');
    record = this.assertContentAllowed(record, options);
    const model = options.model?.trim() || record.defaultModel?.trim() || '';
    if (!model) throw new HttpError(400, 'Indica un modelo o configura uno por defecto.');
    return { record, provider: this.buildProvider(record), model };
  }
}
