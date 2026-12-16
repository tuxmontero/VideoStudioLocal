import { z } from 'zod';
import { AI_PROVIDER_TYPES } from '../ai/providers.js';
import { NetworkScopeSchema } from '../ai/network-scope.js';

const httpUrl = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL http(s) no válida' },
  );

export const AIProviderTypeSchema = z.enum(AI_PROVIDER_TYPES);

export const AIProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: AIProviderTypeSchema,
  baseUrl: z.string().min(1),
  networkScope: NetworkScopeSchema,
  hasKey: z.boolean(),
  keyMasked: z.string().nullable(),
  defaultModel: z.string().nullable(),
  contextTokens: z.number().int().min(512).max(131072),
  timeoutMs: z.number().int().min(10000).max(600000),
  enabled: z.boolean(),
  allowInternetTranscripts: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type AIProvider = z.infer<typeof AIProviderSchema>;

export const AIProviderListSchema = z.object({
  data: z.array(AIProviderSchema),
  total: z.number().int().min(0),
});

const apiKeyField = z.string().max(500).nullable().optional();

export const CreateProviderBodySchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    type: AIProviderTypeSchema,
    baseUrl: httpUrl.optional(),
    apiKey: apiKeyField,
    defaultModel: z.string().trim().max(120).nullable().optional(),
    contextTokens: z.number().int().min(512).max(131072).default(8192),
    timeoutMs: z.number().int().min(10000).max(600000).default(120000),
    enabled: z.boolean().default(true),
    allowInternetTranscripts: z.boolean().default(false),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.type === 'openrouter' && (!body.apiKey || !body.apiKey.trim())) {
      ctx.addIssue({
        path: ['apiKey'],
        code: z.ZodIssueCode.custom,
        message: 'OpenRouter requiere una clave API.',
      });
    }
    if ((body.type === 'opencode' || body.type === 'custom') && !body.baseUrl) {
      ctx.addIssue({
        path: ['baseUrl'],
        code: z.ZodIssueCode.custom,
        message: 'Indica la URL base del proveedor.',
      });
    }
  });
export type CreateProviderBody = z.infer<typeof CreateProviderBodySchema>;

export const UpdateProviderBodySchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    baseUrl: httpUrl.optional(),
    apiKey: apiKeyField,
    defaultModel: z.string().trim().max(120).nullable().optional(),
    contextTokens: z.number().int().min(512).max(131072).optional(),
    timeoutMs: z.number().int().min(10000).max(600000).optional(),
    enabled: z.boolean().optional(),
    allowInternetTranscripts: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.name !== undefined ||
      body.baseUrl !== undefined ||
      body.apiKey !== undefined ||
      body.defaultModel !== undefined ||
      body.contextTokens !== undefined ||
      body.timeoutMs !== undefined ||
      body.enabled !== undefined ||
      body.allowInternetTranscripts !== undefined,
    { message: 'Indica al menos un campo a cambiar.' },
  );
export type UpdateProviderBody = z.infer<typeof UpdateProviderBodySchema>;

export const ProviderTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().min(0),
  models: z.array(z.string()),
  chatOk: z.boolean(),
  error: z.string().nullable(),
});
export type ProviderTestResult = z.infer<typeof ProviderTestResultSchema>;

export const ProviderModelsSchema = z.object({
  models: z.array(z.string()),
});

export const ChatMessageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().min(1).max(40000),
  })
  .strict();
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const StreamChatBodySchema = z
  .object({
    messages: z.array(ChatMessageSchema).min(1).max(50),
    model: z.string().trim().min(1).max(120).optional(),
    temperature: z.number().min(0).max(2).optional(),
    confirmInternet: z.boolean().default(false),
    rememberConsent: z.boolean().default(false),
  })
  .strict();
export type StreamChatBody = z.infer<typeof StreamChatBodySchema>;
