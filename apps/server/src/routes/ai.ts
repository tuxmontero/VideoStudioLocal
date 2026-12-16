import type { FastifyInstance } from 'fastify';
import {
  AIProviderListSchema,
  AIProviderSchema,
  ApplySuggestionBodySchema,
  CreateProviderBodySchema,
  CreateSuggestionBodySchema,
  ProviderModelsSchema,
  ProviderTestResultSchema,
  StreamChatBodySchema,
  SuggestionAppliedResponseSchema,
  SuggestionListSchema,
  SuggestionSchema,
  UpdateProviderBodySchema,
} from '@videostudio/shared';
import type { SuggestionsService } from '../services/ai/suggestions.js';
import type { AIProviderService } from '../services/ai/providers.js';

interface AIRouteDeps {
  providers: AIProviderService;
  suggestions: SuggestionsService;
}

export function registerAIRoutes(app: FastifyInstance, deps: AIRouteDeps): void {
  const { providers, suggestions } = deps;

  // --- Proveedores ----------------------------------------------------------

  app.get('/api/ai/providers', async () => {
    const data = providers.list();
    return AIProviderListSchema.parse({ data, total: data.length });
  });

  app.post('/api/ai/providers', async (request, reply) => {
    const body = CreateProviderBodySchema.parse(request.body);
    return reply.code(201).send(AIProviderSchema.parse(providers.create(body)));
  });

  app.patch('/api/ai/providers/:id', async (request) => {
    const { id } = request.params as { id: string };
    const body = UpdateProviderBodySchema.parse(request.body);
    return AIProviderSchema.parse(providers.update(id, body));
  });

  app.delete('/api/ai/providers/:id', async (request) => {
    const { id } = request.params as { id: string };
    providers.remove(id);
    return { deleted: true };
  });

  app.post('/api/ai/providers/:id/test', async (request) => {
    const { id } = request.params as { id: string };
    const result = await providers.testConnection(id);
    return ProviderTestResultSchema.parse(result);
  });

  app.get('/api/ai/providers/:id/models', async (request) => {
    const { id } = request.params as { id: string };
    return ProviderModelsSchema.parse({ models: await providers.listModels(id) });
  });

  // --- Chat en streaming SSE -----------------------------------------------

  app.post('/api/ai/providers/:id/chat/stream', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = StreamChatBodySchema.parse(request.body ?? {});
    // Valida 404/409/428/400 ANTES de abrir el stream.
    const prepared = providers.prepareContentChat(id, body);

    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    reply.raw.write(': conectado\n\n');

    const send = (event: unknown): void => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };
    const controller = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.on('close', onClose);

    try {
      if (!prepared.provider.chatStream) {
        throw new Error('El proveedor no soporta streaming.');
      }
      const result = await prepared.provider.chatStream(
        {
          messages: body.messages,
          model: prepared.model,
          temperature: body.temperature,
          stream: true,
          signal: controller.signal,
        },
        (text) => send({ type: 'delta', text }),
      );
      send({ type: 'done', usage: result.usage ?? null });
    } catch (error) {
      const message = controller.signal.aborted
        ? 'Petición cancelada.'
        : error instanceof Error
          ? error.message
          : String(error);
      send({ type: 'error', error: message });
    } finally {
      reply.raw.off('close', onClose);
      if (!reply.raw.writableEnded) reply.raw.end();
    }
    return reply;
  });

  // --- Sugerencias aprobables ----------------------------------------------

  app.get('/api/projects/:id/suggestions', async (request) => {
    const { id } = request.params as { id: string };
    const data = suggestions.list(id);
    return SuggestionListSchema.parse({ data, total: data.length });
  });

  app.post('/api/projects/:id/suggestions', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = CreateSuggestionBodySchema.parse(request.body);
    const suggestion = await suggestions.generate(id, body);
    return reply.code(201).send(SuggestionSchema.parse(suggestion));
  });

  app.post('/api/projects/:id/suggestions/:suggestionId/apply', async (request) => {
    const { id, suggestionId } = request.params as { id: string; suggestionId: string };
    const body = ApplySuggestionBodySchema.parse(request.body ?? {});
    return SuggestionAppliedResponseSchema.parse(
      await suggestions.apply(id, suggestionId, body),
    );
  });

  app.post('/api/projects/:id/suggestions/:suggestionId/reject', async (request) => {
    const { id, suggestionId } = request.params as { id: string; suggestionId: string };
    return SuggestionSchema.parse(suggestions.reject(id, suggestionId));
  });

  app.delete('/api/projects/:id/suggestions/:suggestionId', async (request) => {
    const { id, suggestionId } = request.params as { id: string; suggestionId: string };
    suggestions.remove(id, suggestionId);
    return { deleted: true };
  });
}
