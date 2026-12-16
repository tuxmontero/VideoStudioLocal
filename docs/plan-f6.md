# Plan F6 — proveedores de IA y sugerencias aprobables

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final). Decisión aprobada:
> la traducción es texto sugerido para copiar/revisar, no modifica subtítulos en F6.

## Alcance

1. **Proveedores LLM OpenAI-compatible**: `openrouter`, `opencode`, `ollama`, `llamacpp`
   y `custom` (LM Studio, vLLM…), con varias instancias por tipo, URL base, modelo por
   defecto, `contextTokens`, timeout, activado/desactivado y clave cifrada.
2. **Prueba de conexión accionable**: latencia, lista de modelos y chat mínimo; errores
   claros (clave incorrecta, modelo no descargado, servidor apagado, timeout, firewall).
3. **Privacidad primero**: alcance de red calculado por URL (🟢 local / 🟡 LAN / 🔴
   Internet); antes de enviar contenido a un proveedor 🔴 se pide confirmación explícita
   (con opción de recordarla por proveedor); claves AES-256-GCM en `secret.key` local y
   solo se muestra `****abcd`; logs sin claves ni contenido.
4. **Salida estructurada robusta**: `json_schema` primero, validación zod siempre y un
   único reintento con instrucciones + error de zod si el proveedor lo rechaza o el JSON
   no valida. Timeouts y reintentos con backoff solo en red/5xx, nunca en 4xx.
5. **Streaming SSE cancelable** por proveedor para un chat de prueba/asistente de texto,
   con `AbortController` que cancela también la petición al proveedor.
6. **Sugerencias por proyecto** que NUNCA tocan la EDL solas:
   - `cuts`: cortes propuestos (tomas flojas, repeticiones, digresiones).
   - `clips`: fragmentos cortos potenciales para Reels/TikTok con título y motivo.
   - `hook`: ganchos/alternativas de apertura y cierre.
   - `translation`: traducción del texto de la transcripción (o guion) a otro idioma.
   - `overlays`: anotaciones vectoriales y overlays de medios de la biblioteca.
   Las de `cuts` y `overlays` se pueden **aplicar** explícitamente (crean una versión
   nueva de la EDL); las demás se muestran/copian y se marcan como aplicadas o
   descartadas. Todas se guardan con estado `proposed|applied|rejected`.
7. **Transcripciones largas**: troceado por presupuesto de `contextTokens` (estimación
   conservadora de tokens) con combinación de resultados validados.

Fuera de F6: descarga automática de modelos Ollama/llama.cpp (se documenta el comando;
si el modelo no está, el error lo indica), edición del guion en el teleprompter con IA,
sugerencias automáticas sin clic, traducción aplicada a subtítulos de F4 (ver pregunta
abierta), proveedores no OpenAI-compatible (Anthropic/Gemini nativos), compras/licencias.

## Decisiones que conviene discutir antes de escribir código

1. **Claves cifradas con clave local**. `/data/db/secret.key` (32 bytes aleatorios en
   base64, permisos `0600`, se crea en el primer uso). AES-256-GCM: `iv` (12 bytes) +
   `tag` (16 bytes) + ciphertext, guardado con un prefijo de versión
   (`v1:<base64>`). En `ai_providers` solo se guarda `api_key_enc` y `api_key_mask`
   (`****` + últimos 4; si la clave es muy corta, `****`). El frontend nunca recibe la
   clave; `PATCH` con `apiKey` omitido conserva la existente y `apiKey: null` la borra.
   Si `secret.key` se pierde, las claves guardadas no se pueden descifrar: la API
   devuelve un error accionable y hay que volver a introducirlas; el backup incluye
   `db/secret.key`.
2. **Alcance de red derivado de la URL** (`classifyNetworkScope(baseUrl)`):
   - 🟢 `local`: `localhost`, `127.0.0.0/8`, `::1`, `host.docker.internal`.
   - 🟡 `lan`: IPv4 privadas (`10/8`, `172.16/12`, `192.168/16`, `169.254/16`), IPv6
     `fc00::/7`/`fe80::/10` y sufijos `.lan`, `.local`, `.home`, `.internal`.
   - 🔴 `internet`: el resto (incluidos dominios públicos y `openrouter.ai`).
   URLs solo `http(s)`, sin credenciales embebidas (`user:pass@`); se normaliza sin
   barra final. El alcance se recalcula al cambiar `baseUrl` y se devuelve en la API.
3. **URLs por tipo**:
   - `openrouter`: base fija `https://openrouter.ai/api/v1`, clave obligatoria,
     cabeceras `HTTP-Referer: http://localhost:3000` y `X-Title: VideoStudioLocal`.
   - `opencode` / `custom`: base configurable; se usa tal cual (se recomienda terminar
     en `/v1`); si no termina en `/v1` se añade para chat/modelos.
   - `ollama`: base raíz (defecto `http://host.docker.internal:11434`); chat y modelos
     OpenAI en `/v1/...`; lista real de modelos en `GET /api/tags` (se mapean nombres).
   - `llamacpp`: base raíz (defecto `http://host.docker.internal:8080`); salud en
     `GET /health`, chat en `/v1/chat/completions`, modelos en `/v1/models`.
   `compose.yaml` ya tiene `extra_hosts: host.docker.internal:host-gateway` en `app`.
4. **Confirmación para Internet**. Cualquier petición que salga a un proveedor 🔴 con
   contenido del proyecto (transcripción, palabras, guion, prompt de chat) requiere
   `confirmInternet: true` en el body **y** que el proveedor no tenga
   `allowInternetTranscripts`; si falta, la API responde `428 Precondition Required`
   con `{ code: 'confirm_internet_required', providerId, networkScope: 'internet' }` sin
   hacer ninguna petición saliente. Con `rememberConsent: true` se guarda
   `allowInternetTranscripts = 1` para ese proveedor (el aviso sigue visible en la UI y
   se puede revocar en el formulario). Proveedores 🟢/🟡 no requieren confirmación
   (nunca salen de la máquina/LAN), pero la UI muestra siempre su alcance. La prueba de
   conexión usa un chat mínimo `"Responde: ok"` sin contenido del proyecto y no requiere
   confirmación; el chat/asistente libre sí la requiere si el texto va a 🔴.
5. **Sugerencias como propuestas inmutables**. Tabla `ai_suggestions`: cada generación
   guarda tipo, proveedor/modelo, instrucciones, payload validado y estado. Generar no
   toca la EDL ni subtítulos. Aplicar (`cuts`, `overlays`) crea los elementos en una
   transacción con snapshot/versión (`ProjectService.addSuggestedCuts` /
   `addSuggestedOverlays`), marca `applied` y guarda `appliedAt`; rechazar marca
   `rejected`. Aplicar dos veces → `409`. Los cortes aplicados usan `reason: 'manual'`
   con `payload: { origin: 'ai_suggestion', suggestionId, title }` (no se amplía el CHECK
   de `CUT_REASONS`); los overlays/anotaciones se validan con los schemas y servicios de
   F4b (medio existente, layout/geometría, ancla tiempo o palabras) y se insertan en bloque.
6. **Tipos de sugerencia y validación**:
   - `cuts`: `{cuts:[{sourceInMs,sourceOutMs,title,reason,confidence(0-1)}]}`; rangos
     dentro de la duración, `out > in`, sin solaparse entre sí; máximo 20.
   - `clips`: `{clips:[{startMs,endMs,title,hook,reason,confidence}]}`; rangos
     dentro de la duración y `end > start`; máximo 10.
   - `hook`: `{hooks:[{text,style}], closing?}` (2–5 alternativas).
   - `translation`: `{language, text, paragraphs:[{startMs?,endMs?,text}]}`; se pide a
     partir de las palabras/frases de la transcripción si existe o del texto indicado;
     en F6 es texto para copiar/revisar, no modifica subtítulos.
   - `overlays`: `{overlays:[{kind:'annotation'|'image'|'video', mediaId?, label,
     startMs, endMs, config}]}`; `config` validado con los schemas de F4b; si es medio
     debe existir en la biblioteca y coincidir con `kind`; máximo 10.
   En todos los casos el modelo debe devolver JSON estricto y el servidor valida con zod
   antes de guardar.
7. **Salida estructurada con un reintento**. Primera llamada con
   `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`.
   Si el HTTP es 400/422 (proveedor que no soporta `json_schema`), o el contenido no es
   JSON, o zod falla: segunda y última llamada sin `response_format`, con instrucciones
   explícitas de JSON y el error de validación en el prompt. Si vuelve a fallar → error
   `422` legible con el detalle de validación (sin volcar el prompt ni la respuesta
   completa en logs). 401/403 no se reintentan nunca.
8. **Timeouts y reintentos**. Timeout por proveedor (por defecto 120 000 ms, rango
   10 000–600 000). Reintentos con backoff (500 ms, 1 s; máximo 2) solo para errores de
   red, timeouts y HTTP 5xx/429 (respetando `Retry-After` si es corto); nunca para 4xx
   salvo 429. Mensajes accionables: 401 → «clave incorrecta o ausente»; conexión
   rechazada → URL/puerto/firewall/Ollama en 0.0.0.0; modelo no encontrado → `ollama pull`.
9. **Troceado por contexto**. `estimateTokens(text) ≈ ceil(chars / 4)`;
   `chunkTranscriptForTokenBudget(words, maxTokens)` agrupa palabras con timestamps sin
   partir palabras (máximo 10 fragmentos; si no cabe, error 422 explicando que suba
   `contextTokens` o use un proveedor más grande). Cada fragmento se pide por separado
   con su rango de tiempos y los resultados se concatenan; los rangos de `cuts`/`clips`
   se validan de nuevo globalmente (límites por fragmento). Para `hook`/`translation`
   se envía el texto completo o por fragmentos con combinación secuencial.
10. **SSE y cancelación**. `POST /api/ai/providers/:id/chat/stream` responde
    `text/event-stream` con eventos `{type:'delta',text}`, `{type:'done',usage?}` y
    `{type:'error',error}`. El servidor hace `fetch` upstream con `stream:true` y
    `signal`; si el cliente cierra la conexión (`request.raw.on('close')`) se aborta el
    `AbortController` y se cancela el upstream. Los logs solo incluyen `providerId`,
    modelo, duración, estado y tokens (nunca prompt, texto ni clave). El endpoint global
    `/api/events/sse` existente no cambia.

## Esquema de base de datos (migración `0007_ai_providers_suggestions.sql`)

```sql
CREATE TABLE ai_providers (
  id                          TEXT PRIMARY KEY,
  name                        TEXT NOT NULL,
  type                        TEXT NOT NULL CHECK (type IN
                                ('openrouter', 'opencode', 'ollama', 'llamacpp', 'custom')),
  base_url                    TEXT NOT NULL,
  api_key_enc                 TEXT,
  api_key_mask                TEXT,
  default_model               TEXT,
  context_tokens              INTEGER NOT NULL DEFAULT 8192 CHECK (context_tokens >= 512),
  timeout_ms                  INTEGER NOT NULL DEFAULT 120000
                                CHECK (timeout_ms BETWEEN 10000 AND 600000),
  enabled                     INTEGER NOT NULL DEFAULT 1,
  allow_internet_transcripts  INTEGER NOT NULL DEFAULT 0,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL
);

CREATE TABLE ai_suggestions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider_id   TEXT REFERENCES ai_providers(id) ON DELETE SET NULL,
  provider_name TEXT,
  provider_type TEXT,
  model         TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN
                  ('cuts', 'hook', 'clips', 'translation', 'overlays')),
  status        TEXT NOT NULL CHECK (status IN ('proposed', 'applied', 'rejected')),
  payload_json  TEXT NOT NULL,
  meta_json     TEXT,
  instructions  TEXT,
  created_at    INTEGER NOT NULL,
  applied_at    INTEGER
);

CREATE INDEX ai_suggestions_project ON ai_suggestions(project_id, created_at DESC);
```

`provider_id` pasa a `NULL` si se borra el proveedor, pero la sugerencia histórica
conserva `provider_name/type` y sigue siendo válida.

## Aritmética y contratos en `packages/shared`

- `schemas/ai.ts`: tipos de proveedor y alcance de red; `AIProviderSchema` (público:
  `id, name, type, baseUrl, networkScope, hasKey, keyMasked, defaultModel, contextTokens,
  timeoutMs, enabled, allowInternetTranscripts, createdAt, updatedAt`);
  `CreateProviderBodySchema`, `UpdateProviderBodySchema` (apiKey opcional/null),
  `ProviderTestResultSchema` (`{ok, latencyMs, models, chatOk, error?}`),
  `ProviderModelsSchema`, `ChatMessageSchema`, `StreamChatBodySchema`.
- `schemas/suggestions.ts`: `SUGGESTION_TYPES`, `SUGGESTION_STATUSES`, payload schemas
  por tipo (los de arriba), `SuggestionSchema`, `CreateSuggestionBodySchema`
  (`{providerId, type, model?, instructions?, language?, confirmInternet?, rememberConsent?}`),
  `ApplySuggestionBodySchema` (`{indexes?: number[]}`), `SuggestionListSchema`.
- `ai/network-scope.ts`: `classifyNetworkScope(url)` y `isLoopbackHost` puros y
  probados (IPv4/IPv6 literales, hostnames, scheme/credenciales).
- `ai/tokens.ts`: `estimateTokens(text)` y `chunkTranscriptForTokenBudget(words, maxTokens)`
  (agrupa por frases/pausas sin partir palabras; devuelve fragmentos con
  `sourceStartMs/sourceEndMs`).
- `ai/mask.ts`: `maskApiKey(key)` (`****` + últimos 4).
- `ai/providers.ts` (tipos): interfaz `LLMProvider` común del skill (`listModels`,
  `health`, `chat`), con `ChatRequest/ChatResponse` y tipos de streaming.

## Servidor

- `services/ai/crypto.ts`: carga/crea `secret.key` (0600), `encryptApiKey`,
  `decryptApiKey` (AES-256-GCM, prefijo `v1:`; error claro si la clave falta).
- `services/ai/http-provider.ts`: `OpenAICompatibleProvider` parametrizado por tipo
  (`openrouter`, `opencode`, `ollama`, `llamacpp`, `custom`): normalización de URL,
  cabeceras de auth/OpenRouter, `listModels` (incluye `/api/tags` en Ollama y
  `/health` en llama.cpp), `chat` con timeout/reintentos, `chatStream` con callback de
  deltas y `AbortSignal`. Clasificación de errores accionable; **nunca** loguea
  cabeceras, clave ni body.
- `services/ai/structured.ts`: `generateStructured(provider, { schema, prompt, model,
  temperature, maxTokens, signal })` con `json_schema` y reintento único con error zod;
  extracción segura de JSON de la respuesta (sin code fences) y validación.
- `services/ai/prompts.ts`: system/user prompts por tipo de sugerencia (en español,
  con instrucciones de tiempos en ms source time, no inventar rangos, JSON estricto);
  incluye duración, transcripción con tiempos, cortes activos, marcadores y biblioteca de
  medios para `overlays`.
- `db/ai-providers.ts` (CRUD; guarda cifrado/máscara, devuelve público con alcance de
  red), `db/suggestions.ts` (insert/list/byId/updateStatus).
- `services/ai/providers.ts`: validación de creación/edición (URL, tipo, clave
  obligatoria en openrouter, defaults por tipo), prueba de conexión (listModels +
  chat mínimo `"ok"`, mide latencia y devuelve error accionable), listado de modelos,
  construcción del provider con clave descifrada solo en memoria.
- `services/ai/suggestions.ts`: comprobación de confirmación 🔴 (`428
  confirm_internet_required`), construcción del prompt/contexto (proyecto, transcripción,
  medios), troceado por contexto, llamada estructurada, validación zod global, guardado
  `proposed`; `applySuggestion(projectId, id, indexes?)` (solo `cuts` y `overlays`;
  `409` si ya aplicada; transacción + versión; `400` si algún rango/medio no valida) y
  `rejectSuggestion`.
- `services/ai/stream.ts` + ruta SSE: proxy del stream OpenAI → SSE propio, errores
  como evento `error`, cancelación por cierre de conexión, heartbeat opcional.
- `services/projects.ts`: `addSuggestedCuts(projectId, cuts, suggestionId)` y
  `addSuggestedOverlays(projectId, overlays, suggestionId)` en una transacción, con
  snapshot/versión (`sugerencia IA: …`), refresh de huérfanos de overlays.
- Rutas: `routes/ai.ts` (proveedores, test, models, chat stream, sugerencias);
  registro en `app.ts`. Sin cambios en el resto de servicios.

## API

| Método y ruta | Uso |
|---|---|
| `GET/POST /api/ai/providers` | lista pública (sin claves, con `networkScope` y `keyMasked`) / crea instancia |
| `PATCH/DELETE /api/ai/providers/:id` | edita (clave omitida conserva, null borra) / borra |
| `POST /api/ai/providers/:id/test` | prueba de conexión: latencia, modelos y chat mínimo; errores accionables |
| `GET /api/ai/providers/:id/models` | lista de modelos del proveedor |
| `POST /api/ai/providers/:id/chat/stream` | SSE de chat/asistente (`delta`/`done`/`error`), cancelable; 428 si Internet sin confirmar |
| `GET/POST /api/projects/:id/suggestions` | historial de sugerencias / generar una nueva (no aplica nada) |
| `POST /api/projects/:id/suggestions/:suggestionId/apply` | aplica `cuts`/`overlays` (con `indexes?`) con versión nueva; 409 si ya aplicada |
| `POST /api/projects/:id/suggestions/:suggestionId/reject` | descarta una sugerencia propuesta |
| `DELETE /api/projects/:id/suggestions/:suggestionId` | borra del historial (no deshace cambios ya aplicados) |

## UI

- **Página IA** (`#/ai`, nav «IA»):
  - Lista de proveedores con badge de alcance (🟢 Local / 🟡 LAN / 🔴 Internet), tipo,
    URL, modelo, clave enmascarada (`****abcd`) y estado. Alta/edición con valores por
    defecto por tipo, campo de clave tipo `password` (nunca se rellena con la actual),
    toggles de activado y «Permitir enviar transcripciones a Internet sin preguntar».
  - Botones Probar conexión (muestra latencia, modelos y resultado del chat mínimo, o el
    error con pista), Ver modelos y Borrar.
  - **Chat de prueba** con streaming SSE: selector de proveedor/modelo, prompt, botón
    Enviar/Cancelar; si el proveedor es 🔴 pide confirmación explícita antes de enviar;
    el texto aparece en vivo y cancelar corta la petición (también en servidor).
  - Estados de error legibles con API caída y formularios accesibles.
- **Editor → tarjeta Sugerencias IA** (`components/suggestions-panel.tsx`):
  - Proveedor (solo habilitados), tipo de sugerencia, modelo (lista/campo con
    `datalist`), instrucciones opcionales, idioma para traducción; botón **Generar**.
  - Si el proveedor es 🔴 y no tiene consentimiento, la UI muestra un aviso/modal:
    «Se enviará la transcripción y datos del proyecto a <proveedor> (Internet)» con
    checkbox «No volver a preguntar para este proveedor»; al confirmar envía
    `confirmInternet: true` (y `rememberConsent` si procede). Si llega `428` se abre el
    mismo aviso.
  - Lista de sugerencias con tipo, estado, proveedor/modelo y fecha; render por tipo:
    rangos con tiempos y casillas para `cuts`/`overlays` seleccionables y botón
    **Aplicar seleccionados**; `hook`/`clips`/`translation` con texto y botón Copiar,
    **Marcar aplicada** y **Descartar**; borrar del historial.
  - Tras aplicar cortes/overlays se actualiza el `ProjectDetail` (timeline, overlays,
    historial) y se avisa de la versión nueva.
- `apps/web/src/lib/api.ts` ampliado (con lectura de SSE por `fetch` + `ReadableStream` y
  `AbortController`); `App.tsx` con `#/ai`; nav nuevo.

## Ficheros

```
apps/server/drizzle/0007_ai_providers_suggestions.sql
apps/server/src/db/{ai-providers,suggestions}.ts
apps/server/src/services/ai/{crypto,http-provider,structured,prompts,providers,suggestions,stream}.ts
apps/server/src/routes/ai.ts
apps/server/src/services/projects.ts            addSuggestedCuts / addSuggestedOverlays
apps/server/src/app.ts
apps/server/test/ai/{providers,crypto,structured,suggestions,stream}.test.ts
apps/web/src/pages/ai.tsx
apps/web/src/components/{suggestions-panel,provider-form}.tsx
apps/web/src/App.tsx, components/layout.tsx, lib/api.ts, pages/project-editor.tsx
packages/shared/src/schemas/{ai,suggestions}.ts
packages/shared/src/ai/{network-scope,tokens,mask,providers}.ts
packages/shared/test/{network-scope,chunk}.test.ts
docs/{architecture,plan-f6,troubleshooting}.md, AGENTS.md, README.md, .agents/skills/llm-providers/SKILL.md
```

## Pruebas

- **Unitarias (toolbox, sin red)**
  - `classifyNetworkScope`: loopback IPv4/IPv6, host.docker.internal, RFC1918, ULA,
    sufijos LAN, dominios públicos, URL inválida, credenciales embebidas.
  - `maskApiKey` y cifrado: roundtrip, clave corta, clave incorrecta/ausente, permisos
    0600 del fichero de clave, formato `v1:`.
  - `estimateTokens` y `chunkTranscriptForTokenBudget`: no parte palabras, conserva
    orden y rangos de tiempos, respeta el presupuesto y falla con demasiados fragmentos.
  - Schemas de proveedores y de los 5 payloads de sugerencia (rangos invertidos, fuera de
    duración, solapes, medios inexistentes, JSON inválido).
  - `generateStructured` con servidor HTTP local simulado: éxito con `json_schema`,
    fallback cuando el proveedor rechaza `response_format` (400), fallback cuando el JSON
    no valida y acierto al segundo intento, fallo tras segundo intento, 401 sin
    reintento, timeout/5xx con backoff.
  - `OpenAICompatibleProvider`: cabeceras OpenRouter, listado Ollama `/api/tags`,
    llama.cpp `/health`, normalización de URLs, errores accionables; **sin Internet
    real** (servidor local `node:http` en 127.0.0.1).
  - Confirmación 🔴: sin `confirmInternet` → 428 y
    **cero peticiones** al proveedor; con
    `rememberConsent` se persiste; mantener consentimiento no pide de nuevo; 🟢/🟡 no piden.
  - `SuggestionsService` con provider falso: genera y guarda `proposed` sin tocar EDL,
    aplica `cuts` (cortes creados, versión nueva, payload con suggestionId), aplica
    `overlays` (anotación y medio existente, huérfanos refrescados), `409` al reaplicar,
    `reject`, borrar historial no deshace EDL, `apply` ignora índices inválidos con 400.
  - SSE: el stream emite `delta` y `done`; abortar el `AbortController` cierra el
    upstream y emite `error`/termina; logs sin clave ni prompt (capturar logger falso y
    comprobar que no aparecen).
- **Integración real local (sin Internet)**
  - Levantar un **servidor LLM OpenAI-compatible simulado** en el host
    (`127.0.0.1:18080`, alcanzable desde `app` como `host.docker.internal:18080`) que
    implemente `/v1/models`, `/v1/chat/completions` (JSON y stream SSE, con respuestas
    preparadas para cortes/hook/overlays y un `401` forzado). Crear proveedor `custom`
    🟢, probar conexión (latencia, modelos, chat ok), streaming en `#/ai` con cancelación.
  - Con un proyecto real de prueba (vídeo + transcripción): generar sugerencia de
    `cuts`, comprobar que la EDL no cambia; aplicar seleccionadas y ver la versión
    nueva/duración; rechazar otra; generar `overlays` y aplicar una anotación; generar
    `hook`/`clips`/`translation` y copiar; probar JSON inválido del mock → reintento y
    error legible si persiste; probar 401 sin reintento.
  - Proveedor 🔴 con URL no alcanzable (`http://192.0.2.1/v1`): generar sin
    `confirmInternet` → 428 sin tráfico saliente; confirmar → error de red accionable.
  - Comprobar en SQLite que `api_key_enc` no es la clave en claro y que la API solo
    devuelve `****abcd`; comprobar logs de `app` sin clave ni texto de la transcripción.
- **Manual**: `make dev`, crear/editar proveedor, probar conexión, chat streaming con
  cancelar, generar y aplicar sugerencias; recargar y ver persistencia; página usable con
  la API caída.

## Riesgos

1. **Compatibilidad de `json_schema`**: Ollama/llama.cpp/custom pueden no soportarlo;
   el fallback con instrucciones + zod cubre el caso; si el modelo no sigue JSON ni al
   segundo intento se devuelve un 422 claro sin guardar basura.
2. **Respuestas inventadas**: los prompts piden rangos dentro del vídeo y el servidor
   valida límites, solapes y existencia de medios; ninguna sugerencia se aplica sin clic.
3. **Privacidad**: el 428 obligatorio y el consentimiento persistente son la barrera;
   el chat libre también pasa por la misma comprobación si el prompt va a 🔴. Los logs
   deben revisarse para no incluir body/headers.
4. **Pérdida de `secret.key`**: las claves guardadas dejan de descifrar; se documenta y
   se pide reescribirlas; el backup incluye el fichero.
5. **Tiempos largos**: transcripciones que no caben en `contextTokens` se trocean (máx.
   10 fragmentos) y varias llamadas pueden tardar; los timeouts son por petición y la UI
   muestra progreso/estado. La cancelación del fetch del cliente aborta el upstream.
6. **Modelos locales**: Ollama/llama.cpp pueden no estar arrancados o escuchar solo en
   localhost del host; `host.docker.internal` y los mensajes de error lo indican.
7. **Streaming SSE en proxies**: la app se sirve directa en 127.0.0.1; se envían
   cabeceras `no-cache`, `no-transform` y `X-Accel-Buffering: no` como en `/api/events/sse`.

## Pregunta abierta

La traducción en F6 se propone como **texto sugerido para copiar/revisar** (no modifica
subtítulos, porque F4 coloca subtítulos por palabra con tiempos y traducir requiere
realinear palabras o aceptar segmentos por frase). ¿Te vale así o prefieres que F6 ya
genere un estilo/transcripción traducida aplicable a subtítulos?

---

## Resultado (cerrado)

Implementado y verificado con la app real y un **mock OpenAI-compatible local** dentro del
namespace de red de `app` (`127.0.0.1:18080`, sin salir a Internet):

- **Migración 0007**: `ai_providers` y `ai_suggestions`.
- **Proveedores y cifrado**: proveedor `custom` local con clave `sk-local-test-…`;
  la API devuelve `keyMasked: "****9999"`, `networkScope: "local"` y nunca la clave;
  en SQLite `api_key_enc` empieza por `v1:` y no contiene la clave en claro;
  `secret.key` se crea con permisos `0600`. `POST /test` → `ok`, 7 ms, 2 modelos y
  chat mínimo OK. Con clave incorrecta el test devuelve `ok:false` con «Clave API
  incorrecta o ausente (HTTP 401)» y no reintenta el 401.
- **SSE**: `POST /api/ai/providers/:id/chat/stream` emite `delta` por chunk; al cortar
  el cliente (timeout de 1 s) el mock registra `stream aborted by client`: se aborta la
  petición upstream. Logs de la app revisados: 0 apariciones de la clave o del texto de la
  transcripción.
- **Sugerencias** con proyecto de 17 s y transcripción de 37 palabras:
  - `cuts`: 2 cortes propuestos guardados como `proposed` **sin tocar la EDL**; aplicar
    solo el índice 0 crea el corte 1000–2200 ms (`reason: manual`,
    `payload.origin: ai_suggestion`) y la versión «sugerencia IA: 1 corte» (salida
    17 000 → 15 800 ms); reaplicar → `409`.
  - `fallback json_schema`: proveedor con modelo `no-schema` (el mock rechaza
    `response_format` con 400) → reintento sin `response_format` y sugerencia válida.
  - `overlays`: propuesta con flecha (500–1500 ms) y logo de la biblioteca en `pip`
    (2000–3200 ms); al aplicar, los 2 overlays quedan en el proyecto con sus ventanas de
    salida y versión «sugerencia IA: 2 overlays».
  - `hook`, `clips` y `translation`: generadas, mostradas y rechazables; la traducción
    devuelve texto en inglés sin tocar subtítulos.
  - **Internet**: proveedor con URL `http://192.0.2.1/v1` (`networkScope: internet`)
    sin confirmar → **428** con `code: confirm_internet_required` y cero tráfico saliente.
- **UI**: página `#/ai` (badges 🟢/🟡/🔴, clave enmascarada, probar conexión, modelos,
  chat SSE con cancelar y confirmación Internet) y tarjeta Sugerencias IA en el editor con
  formulario, confirmación Internet, listas por tipo, aplicar seleccionados, copiar,
  descartar y borrar; capturas revisadas con Chrome headless.

**Incidencia**: durante la verificación se corrigió que `chatStream` seguía leyendo el
stream tras abortar la señal externa (ahora cancela el reader y lanza «Petición
cancelada.») y que las anotaciones sugeridas con `mediaId: null` pasaran la validación
zod (campo aceptado e ignorado).

**Tests**: 161 en TypeScript (66 shared + 95 server; 18 nuevos de alcance de red,
cifrado, troceado, structured fallback, proveedores, sugerencias y 428) + 12 pytest.
`make typecheck` y `make test` en verde. Proveedores, proyecto, vídeo, medio y guiones
de prueba borrados; la biblioteca queda como estaba (`mono.mp4`).
