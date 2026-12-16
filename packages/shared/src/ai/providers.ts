export const AI_PROVIDER_TYPES = [
  'openrouter',
  'opencode',
  'ollama',
  'llamacpp',
  'custom',
] as const;
export type AIProviderType = (typeof AI_PROVIDER_TYPES)[number];

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_BASE_URLS: Partial<Record<AIProviderType, string>> = {
  openrouter: OPENROUTER_BASE_URL,
  ollama: 'http://host.docker.internal:11434',
  llamacpp: 'http://host.docker.internal:8080',
};

export const PROVIDER_TYPE_LABELS: Record<AIProviderType, string> = {
  openrouter: 'OpenRouter',
  opencode: 'OpenCode',
  ollama: 'Ollama',
  llamacpp: 'llama.cpp',
  custom: 'OpenAI-compatible',
};

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMChatRequest {
  messages: LLMMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  jsonSchema?: unknown;
  stream?: boolean;
  signal?: AbortSignal;
}

export interface LLMChatResponse {
  text: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface LLMHealth {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface LLMProvider {
  listModels(): Promise<string[]>;
  health(): Promise<LLMHealth>;
  chat(req: LLMChatRequest): Promise<LLMChatResponse>;
  chatStream?(
    req: LLMChatRequest,
    onDelta: (text: string) => void,
  ): Promise<LLMChatResponse>;
}
