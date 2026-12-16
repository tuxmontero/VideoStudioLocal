---
name: llm-providers
description: Interfaz LLMProvider, tipos de proveedor soportados, salida estructurada con fallback zod, cifrado de claves, alcance de red y reglas de privacidad. Úsala al implementar proveedores de IA o cualquier función que envíe texto a un modelo.
---

# Proveedores LLM

## Interfaz (packages/shared + server)

`packages/shared/src/ai/providers.ts` define `LLMProvider`:

```ts
interface LLMProvider {
  listModels(): Promise<string[]>;
  health(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  chat(req: LLMChatRequest): Promise<LLMChatResponse>;
  chatStream?(req: LLMChatRequest, onDelta: (text: string) => void): Promise<LLMChatResponse>;
}
```

Implementación: `apps/server/src/services/ai/http-provider.ts`
(`OpenAICompatibleProvider`). Todos hablan OpenAI-compatible (`/v1/chat/completions`,
`/v1/models`).

| Tipo | base_url | Notas |
|---|---|---|
| `openrouter` | fija `https://openrouter.ai/api/v1` | clave obligatoria; cabeceras `HTTP-Referer` y `X-Title` |
| `opencode` | configurable | key configurable; se añade `/v1` si falta |
| `ollama` | `http://host.docker.internal:11434` | chat en `/v1`; modelos en `/api/tags` |
| `llamacpp` | `http://host.docker.internal:8080` | `/health`, `/v1/models` |
| `custom` | libre | LM Studio, vLLM…; se añade `/v1` si falta |

## Salida estructurada

`generateStructured()` en `apps/server/src/services/ai/structured.ts`:

1. Intenta `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`.
2. Si el proveedor lo rechaza (HTTP 400/422) o el contenido no es JSON o zod falla,
   reintenta **una vez** sin `response_format` y con el error de validación en el prompt.
3. Valida SIEMPRE con zod (`SuggestionPayloadSchemas`). Si falla el segundo intento →
   `StructuredOutputError` (HTTP 422 con detalle legible). Nada se guarda ni se aplica solo.

## Privacidad (no negociable)

- `network_scope` calculado por `classifyNetworkScope(baseUrl)`:
  🟢 `local` (localhost, 127/8, ::1, host.docker.internal), 🟡 `lan` (RFC1918, ULA,
  link-local, `.lan/.local/.home/.internal`), 🔴 `internet` (resto).
- Antes de enviar contenido del proyecto (transcripción, guion, prompt) a un proveedor 🔴:
  `confirmInternet: true` o `allowInternetTranscripts` del proveedor; si falta → `428`
  con `{ code: 'confirm_internet_required', providerId, networkScope: 'internet' }` y
  **cero peticiones salientes**. `rememberConsent` persiste el permiso por proveedor.
  La prueba de conexión usa `"Responde solo: ok"` sin contenido del proyecto.
- Clave cifrada con AES-256-GCM (`v1:<base64 iv|tag|ct>`) y clave maestra local
  `/data/db/secret.key` (0600, se crea al primer uso). Al frontend solo llega
  `hasKey` + `keyMasked` (`****` + últimos 4). Si falta `secret.key` no se descifra:
  hay que restaurar el backup o reescribir la clave.
- Nunca se registran claves, cabeceras de autorización, prompts ni respuestas completas;
  los logs solo llevan ids, tipo, modelo, fragmentos, latencia y tokens.

## Timeouts, reintentos y longitud

- Timeout por proveedor (10–600 s; defecto 120 s). Reintentos con backoff SOLO en
  red/timeout/5xx/429; nunca en 401/403/400.
- Errores accionables: 401 → clave incorrecta; ECONNREFUSED → servidor apagado o no escucha
  en 0.0.0.0; modelo no encontrado → `ollama pull`; 404 → URL base incorrecta.
- Transcripciones largas: `chunkTranscriptForTokenBudget(words, maxTokens, 10)` en
  `packages/shared/src/ai/tokens.ts`; prompts por fragmento en
  `apps/server/src/services/ai/prompts.ts` y combinación + validación global en
  `SuggestionsService`.
- Streaming: `POST /api/ai/providers/:id/chat/stream` (SSE `delta`/`done`/`error`,
  `reply.hijack()`); cerrar la conexión aborta el `fetch` upstream. El endpoint global
  `/api/events/sse` no se usa para esto.

## Sugerencias aprobables

- Tipos: `cuts`, `clips`, `hook`, `translation`, `overlays`; se guardan en
  `ai_suggestions` con estado `proposed`. Aplicar `cuts`/`overlays` crea una versión
  nueva en `edl_versions` (`sugerencia IA: …`); el resto solo se marca `applied` o
  `rejected`. La traducción F6 es texto para copiar, no toca subtítulos.
- Cortes aplicados: `reason: 'manual'` + `payload: { origin: 'ai_suggestion', suggestionId, … }`.

## Errores típicos

- `401` → clave incorrecta o ausente (OpenRouter la exige siempre).
- `ECONNREFUSED` contra la LAN → llama-server no escucha en `0.0.0.0` o firewall cerrado.
- `model not found` en Ollama → el modelo no está descargado (`POST /api/pull` o CLI).
- `428 confirm_internet_required` → falta confirmar envío a Internet o recordar consentimiento.
- JSON truncado → subir `max_tokens` o dividir la entrada.
