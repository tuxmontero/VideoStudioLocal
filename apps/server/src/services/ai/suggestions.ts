import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { ZodType } from 'zod';
import {
  AIProviderTypeSchema,
  ApplySuggestionBodySchema,
  CreateSuggestionBodySchema,
  SuggestionPayloadSchemas,
  SuggestionSchema,
  classifyNetworkScope,
  type CreateSuggestionBody,
  type Suggestion,
  type SuggestionType,
} from '@videostudio/shared';
import type { MarkersRepo } from '../../db/markers.js';
import type { MediaRepo } from '../../db/media.js';
import type { ProjectsRepo } from '../../db/projects.js';
import type { SuggestionsRepo, SuggestionRecord } from '../../db/suggestions.js';
import type { TranscriptsRepo } from '../../db/transcripts.js';
import { HttpError } from '../../http-error.js';
import type { ProjectService } from '../projects.js';
import { LLMHttpError } from './http-provider.js';
import {
  buildPromptBatches,
  estimatePromptTokens,
  jsonSchemaFor,
  mergeChunkPayloads,
  type PromptContext,
} from './prompts.js';
import type { AIProviderService } from './providers.js';
import { generateStructured, StructuredOutputError } from './structured.js';

interface SuggestionsDeps {
  projects: ProjectsRepo;
  projectService: ProjectService;
  providers: AIProviderService;
  suggestions: SuggestionsRepo;
  transcripts: TranscriptsRepo;
  markers: MarkersRepo;
  media: MediaRepo;
  logger: Logger;
}

const parsePayload = (type: SuggestionType, json: string): unknown => {
  const schema = SuggestionPayloadSchemas[type];
  return schema.parse(JSON.parse(json) as unknown);
};

/** Sugerencias IA por proyecto: se guardan propuestas y solo se aplican a mano. */
export class SuggestionsService {
  constructor(private readonly deps: SuggestionsDeps) {}

  private parseRow(row: SuggestionRecord): Suggestion {
    const base = {
      id: row.id,
      projectId: row.projectId,
      providerId: row.providerId,
      providerName: row.providerName,
      providerType: row.providerType ? AIProviderTypeSchema.safeParse(row.providerType).data ?? null : null,
      model: row.model,
      status: row.status,
      meta: row.metaJson ? (JSON.parse(row.metaJson) as unknown) : null,
      instructions: row.instructions,
      createdAt: row.createdAt,
      appliedAt: row.appliedAt,
    };
    const payload = parsePayload(row.type, row.payloadJson);
    return SuggestionSchema.parse({ ...base, type: row.type, payload });
  }

  private requireRow(projectId: string, suggestionId: string): SuggestionRecord {
    const row = this.deps.suggestions.byId(suggestionId);
    if (!row || row.projectId !== projectId) {
      throw new HttpError(404, 'Sugerencia no encontrada.');
    }
    return row;
  }

  list(projectId: string): Suggestion[] {
    if (!this.deps.projects.byId(projectId)) throw new HttpError(404, 'Proyecto no encontrado.');
    return this.deps.suggestions.listByProject(projectId).map((row) => this.parseRow(row));
  }

  async generate(projectId: string, rawBody: CreateSuggestionBody): Promise<Suggestion> {
    const body = CreateSuggestionBodySchema.parse(rawBody);
    if (!this.deps.projects.byId(projectId)) throw new HttpError(404, 'Proyecto no encontrado.');
    let record = this.deps.providers.getRecord(body.providerId);
    if (!record.enabled) throw new HttpError(409, 'El proveedor está desactivado.');
    record = this.deps.providers.assertContentAllowed(record, body);
    const model = body.model?.trim() || record.defaultModel?.trim() || '';
    if (!model) throw new HttpError(400, 'Indica un modelo o configura uno por defecto.');

    const detail = this.deps.projectService.detail(projectId);
    const header = this.deps.transcripts.byVideo(detail.videoId);
    const words = header ? this.deps.transcripts.words(detail.videoId) : [];
    if (body.type !== 'translation' && words.length === 0) {
      throw new HttpError(422, 'Transcribe el vídeo antes de pedir este tipo de sugerencia.');
    }
    if (body.type === 'translation' && words.length === 0 && !body.instructions?.trim()) {
      throw new HttpError(422, 'No hay transcripción ni texto indicado para traducir.');
    }
    const markers = this.deps.markers.listByVideo(detail.videoId);
    const media = this.deps.media.list({ page: 1, pageSize: 200 }).data;

    const context: PromptContext = {
      projectName: detail.name,
      durationMs: detail.video.durationMs ?? 0,
      cuts: detail.cuts.map((cut) => ({
        sourceInMs: cut.sourceInMs,
        sourceOutMs: cut.sourceOutMs,
        enabled: cut.enabled,
        reason: cut.reason,
      })),
      markers: markers.map((marker) => ({
        timeMs: marker.timeMs,
        endMs: marker.endMs,
        kind: marker.kind,
        note: marker.note,
      })),
      words,
      media,
      instructions: body.instructions,
      language: body.language,
      contextTokens: record.contextTokens,
    };

    let batches;
    try {
      batches = buildPromptBatches(body.type, context);
    } catch (error) {
      throw new HttpError(422, error instanceof Error ? error.message : String(error));
    }
    if (!batches.length) throw new HttpError(422, 'No hay contenido que enviar al modelo.');

    const schema = SuggestionPayloadSchemas[body.type] as unknown as ZodType<unknown>;
    const jsonSchema = jsonSchemaFor(body.type);
    const provider = this.deps.providers.buildProvider(record);
    const payloads: unknown[] = [];
    let promptTokens = 0;
    let completionTokens = 0;
    let attemptsTotal = 0;
    const started = Date.now();

    for (const batch of batches) {
      try {
        const result = await generateStructured({
          provider,
          schema,
          schemaName: `sugerencia_${body.type}`,
          jsonSchema,
          messages: batch.messages,
          model,
          temperature: 0.2,
          maxTokens: 3000,
        });
        payloads.push(result.value);
        attemptsTotal += result.attempts;
        promptTokens += result.usage?.promptTokens ?? estimatePromptTokens(batch.messages);
        completionTokens += result.usage?.completionTokens ?? 0;
      } catch (error) {
        if (error instanceof StructuredOutputError) {
          throw new HttpError(422, error.message);
        }
        if (error instanceof LLMHttpError) {
          throw new HttpError(502, error.message);
        }
        if (error instanceof HttpError) throw error;
        throw new HttpError(
          502,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    const merged = mergeChunkPayloads(body.type, payloads);
    const checked = schema.safeParse(merged);
    if (!checked.success) {
      throw new HttpError(
        422,
        `La sugerencia combinada no es válida: ${checked.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }

    const networkScope = classifyNetworkScope(record.baseUrl);
    const row = this.deps.suggestions.insert({
      id: randomUUID(),
      projectId,
      providerId: record.id,
      providerName: record.name,
      providerType: record.type,
      model,
      type: body.type,
      status: 'proposed',
      payloadJson: JSON.stringify(checked.data),
      metaJson: JSON.stringify({
        chunks: batches.length,
        networkScope,
        attempts: attemptsTotal,
        usage: { promptTokens, completionTokens },
      }),
      instructions: body.instructions?.trim() || null,
    });
    this.deps.logger.info(
      {
        projectId,
        suggestionId: row.id,
        type: body.type,
        model,
        providerId: record.id,
        chunks: batches.length,
        latencyMs: Date.now() - started,
      },
      'sugerencia IA generada',
    );
    return this.parseRow(row);
  }

  async apply(
    projectId: string,
    suggestionId: string,
    rawBody: unknown,
  ): Promise<{ suggestion: Suggestion; project?: unknown }> {
    if (!this.deps.projects.byId(projectId)) throw new HttpError(404, 'Proyecto no encontrado.');
    const row = this.requireRow(projectId, suggestionId);
    if (row.status !== 'proposed') {
      throw new HttpError(409, 'La sugerencia ya fue aplicada o descartada.');
    }
    const body = ApplySuggestionBodySchema.parse(rawBody ?? {});
    const suggestion = this.parseRow(row);

    if (suggestion.type === 'cuts' || suggestion.type === 'overlays') {
      const items =
        suggestion.type === 'cuts' ? suggestion.payload.cuts : suggestion.payload.overlays;
      const indexes = body.indexes ?? items.map((_, index) => index);
      const unique = [...new Set(indexes)].sort((a, b) => a - b);
      if (!unique.length) throw new HttpError(400, 'Selecciona al menos un elemento.');
      for (const index of unique) {
        if (!Number.isInteger(index) || index < 0 || index >= items.length) {
          throw new HttpError(400, `Índice fuera de rango: ${index}.`);
        }
      }
      if (suggestion.type === 'cuts') {
        const selected = unique.map((index) => suggestion.payload.cuts[index]!);
        const project = this.deps.projectService.addSuggestedCuts(projectId, selected, row.id);
        this.deps.suggestions.updateStatus(row.id, 'applied', Date.now());
        return { suggestion: this.parseRow(this.requireRow(projectId, suggestionId)), project };
      }
      const selected = unique.map((index) => suggestion.payload.overlays[index]!);
      const project = this.deps.projectService.addSuggestedOverlays(projectId, selected, row.id);
      this.deps.suggestions.updateStatus(row.id, 'applied', Date.now());
      return { suggestion: this.parseRow(this.requireRow(projectId, suggestionId)), project };
    }

    // hook / clips / translation: no tocan la EDL, solo se marcan como aplicadas.
    this.deps.suggestions.updateStatus(row.id, 'applied', Date.now());
    return { suggestion: this.parseRow(this.requireRow(projectId, suggestionId)) };
  }

  reject(projectId: string, suggestionId: string): Suggestion {
    const row = this.requireRow(projectId, suggestionId);
    if (row.status !== 'proposed') {
      throw new HttpError(409, 'La sugerencia ya fue aplicada o descartada.');
    }
    this.deps.suggestions.updateStatus(row.id, 'rejected', null);
    return this.parseRow(this.requireRow(projectId, suggestionId));
  }

  remove(projectId: string, suggestionId: string): void {
    this.requireRow(projectId, suggestionId);
    this.deps.suggestions.delete(suggestionId);
  }
}
