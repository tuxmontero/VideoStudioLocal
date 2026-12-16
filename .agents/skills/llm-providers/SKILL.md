---
name: llm-providers
description: Interfaz LLMProvider, tipos de proveedor soportados, salida estructurada con fallback zod, cifrado de claves, alcance de red y reglas de privacidad. Úsala al implementar proveedores de IA o cualquier función que envíe texto a un modelo.
---

# Proveedores LLM

## Interfaz (packages/shared + server)

```ts
interface LLMProvider {
  listModels(): Promise<string[]>;
  health(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  chat(req: {
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
    model?: string;
    temperature?: number;
    jsonSchema?: unknown;
    stream?: boolean;
    signal?: AbortSignal;
  }): Promise<{ text: string; usage?: { promptTokens?: number; completionTokens?: number } }>;
}
```

Todos los tipos hablan OpenAI-compatible (`/v1/chat/completions`, `/v1/models`).

| Tipo | base_url | Notas |
|---|---|---|
| `openrouter` | fija `https://openrouter.ai/api/v1` | key obligatoria; cabeceras `HTTP-Referer` y `X-Title` |
| `opencode` | configurable | key configurable |
| `ollama` | `http://host:11434` | chat en `/v1`, modelos en `/api/tags`, pull en `POST /api/pull` |
| `llamacpp` | `http://host:8080` | `/health`, `/v1/models` (suele haber uno solo) |
| `custom` | libre | LM Studio, vLLM… |

## Salida estructurada

1. Intenta `response_format: { type: 'json_schema', json_schema }`.
2. Si el proveedor lo rechaza o el JSON no valida, reintenta **una vez** con instrucciones en el prompt + el error de validación de zod.
3. Valida SIEMPRE con zod. Nada entra en la EDL sin validar y sin aprobación humana.

## Privacidad (no negociable)

- `network_scope`: 🟢 local (127.0.0.1, misma máquina), 🟡 LAN (RFC1918, `.lan`, `.local`), 🔴 internet.
- Antes de enviar una transcripción a un proveedor 🔴: confirmación explícita, con opción "no volver a preguntar para este proveedor".
- La clave se guarda cifrada (AES-256-GCM con clave local en `/data/db/secret.key`) y al frontend solo llega `****abcd`.
- Nunca se registran claves ni el contenido completo de las peticiones.

## Timeouts, reintentos y longitud

- Timeout por defecto 120 s (modelos locales); configurable por proveedor.
- Reintentos con backoff SOLO en errores de red/5xx. Nunca en 4xx.
- Transcripciones largas: trocear según `context_tokens`, procesar y combinar.
- Streaming: SSE desde Fastify hacia el frontend, con `AbortController` para cancelar.

## Errores típicos

- `401` → clave incorrecta o ausente (OpenRouter la exige siempre).
- `ECONNREFUSED` contra la LAN → llama-server no escucha en `0.0.0.0` o firewall cerrado.
- `model not found` en Ollama → el modelo no está descargado (`POST /api/pull`).
- JSON truncado → subir `max_tokens` o dividir la entrada.