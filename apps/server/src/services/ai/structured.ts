import type { LLMChatResponse, LLMMessage, LLMProvider } from '@videostudio/shared';
import type { ZodType } from 'zod';
import { LLMHttpError } from './http-provider.js';

export class StructuredOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StructuredOutputError';
  }
}

export interface StructuredRequest<T> {
  provider: LLMProvider;
  schema: ZodType<T>;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  messages: LLMMessage[];
  model: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface StructuredResult<T> {
  value: T;
  attempts: 1 | 2;
  usage?: LLMChatResponse['usage'];
}

const stripCodeFence = (text: string): string => {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
};

export function validateJsonText<T>(
  schema: ZodType<T>,
  rawText: string,
): { ok: true; value: T } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(rawText));
  } catch {
    return { ok: false, error: 'La respuesta no es JSON válido.' };
  }
  const checked = schema.safeParse(parsed);
  if (!checked.success) {
    return {
      ok: false,
      error: checked.error.issues
        .map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
        .join('; ')
        .slice(0, 500),
    };
  }
  return { ok: true, value: checked.data };
}

/**
 * Salida estructurada: primero json_schema; si el proveedor lo rechaza (400/422)
 * o el JSON/zod no valida, un único reintento con instrucciones + error zod.
 * 401/403 y otros 4xx no se reintentan; 5xx/red ya vienen reintentados del cliente.
 */
export async function generateStructured<T>(
  request: StructuredRequest<T>,
): Promise<StructuredResult<T>> {
  let firstError: string | null = null;
  try {
    const response = await request.provider.chat({
      messages: request.messages,
      model: request.model,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      jsonSchema: {
        name: request.schemaName,
        strict: true,
        schema: request.jsonSchema,
      },
      signal: request.signal,
    });
    const checked = validateJsonText(request.schema, response.text);
    if (checked.ok) {
      return { value: checked.value, attempts: 1, usage: response.usage };
    }
    firstError = checked.error;
  } catch (error) {
    if (error instanceof LLMHttpError) {
      if (error.status !== 400 && error.status !== 422) throw error;
      firstError = `El proveedor rechazó el formato estructurado (HTTP ${error.status}): ${error.message}`;
    } else {
      throw error;
    }
  }

  const retryMessages: LLMMessage[] = [
    ...request.messages,
    {
      role: 'user',
      content:
        'Tu respuesta anterior no fue un JSON válido para el esquema pedido. ' +
        `Error: ${firstError ?? 'formato incorrecto'}. ` +
        'Responde ÚNICAMENTE con un objeto JSON que cumpla exactamente el esquema solicitado, sin markdown, sin explicaciones y sin texto fuera del JSON.',
    },
  ];

  let secondResponse: LLMChatResponse;
  try {
    secondResponse = await request.provider.chat({
      messages: retryMessages,
      model: request.model,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof LLMHttpError) {
      throw new StructuredOutputError(
        `El proveedor rechazó la petición tras reintentar: ${error.message}`,
      );
    }
    throw error;
  }

  const second = validateJsonText(request.schema, secondResponse.text);
  if (!second.ok) {
    throw new StructuredOutputError(
      `El modelo no devolvió un JSON válido tras el reintento: ${second.error}`,
    );
  }
  return { value: second.value, attempts: 2, usage: secondResponse.usage };
}
