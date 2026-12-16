import { describe, expect, it } from 'vitest';
import { maskApiKey } from '../src/ai/mask.js';
import { classifyNetworkScope } from '../src/ai/network-scope.js';
import { chunkTranscriptForTokenBudget, estimateTokens } from '../src/ai/tokens.js';
import { CreateProviderBodySchema, StreamChatBodySchema } from '../src/schemas/ai.js';
import {
  CutsSuggestionPayloadSchema,
  HookSuggestionPayloadSchema,
  OverlaysSuggestionPayloadSchema,
  TranslationSuggestionPayloadSchema,
  ClipsSuggestionPayloadSchema,
} from '../src/schemas/suggestions.js';

describe('classifyNetworkScope', () => {
  it('clasifica local, LAN e Internet', () => {
    expect(classifyNetworkScope('http://localhost:11434')).toBe('local');
    expect(classifyNetworkScope('http://127.0.0.1:8080/v1')).toBe('local');
    expect(classifyNetworkScope('http://host.docker.internal:11434')).toBe('local');
    expect(classifyNetworkScope('http://[::1]:8080')).toBe('local');
    expect(classifyNetworkScope('http://192.168.1.20:11434')).toBe('lan');
    expect(classifyNetworkScope('http://10.0.0.5:8080')).toBe('lan');
    expect(classifyNetworkScope('http://172.16.0.1')).toBe('lan');
    expect(classifyNetworkScope('http://172.31.255.255')).toBe('lan');
    expect(classifyNetworkScope('http://172.32.0.1')).toBe('internet');
    expect(classifyNetworkScope('http://169.254.1.1')).toBe('lan');
    expect(classifyNetworkScope('http://ollama.local:11434')).toBe('lan');
    expect(classifyNetworkScope('http://box.lan')).toBe('lan');
    expect(classifyNetworkScope('http://[fd00::1]:8080')).toBe('lan');
    expect(classifyNetworkScope('http://[fe80::1]:8080')).toBe('lan');
    expect(classifyNetworkScope('http://8.8.8.8')).toBe('internet');
    expect(classifyNetworkScope('https://openrouter.ai/api/v1')).toBe('internet');
  });

  it('rechaza URLs inválidas, no http(s) y con credenciales', () => {
    expect(() => classifyNetworkScope('no-es-url')).toThrow();
    expect(() => classifyNetworkScope('ftp://example.com')).toThrow();
    expect(() => classifyNetworkScope('http://user:pass@localhost:8080')).toThrow();
    expect(() => classifyNetworkScope('http://999.1.1.1')).toThrow();
  });
});

describe('maskApiKey', () => {
  it('muestra solo los últimos 4 caracteres', () => {
    expect(maskApiKey('sk-1234567890abcd')).toBe('****abcd');
    expect(maskApiKey('abc')).toBe('****');
    expect(maskApiKey('  abcd  ')).toBe('****');
    expect(maskApiKey('abcdef')).toBe('****cdef');
  });
});

describe('tokens y troceado', () => {
  const word = (idx: number, text: string, startMs: number, endMs: number) => ({
    idx,
    word: text,
    startMs,
    endMs,
    probability: 0.9,
    isFiller: false,
  });

  it('estima tokens y agrupa sin partir palabras conservando rangos', () => {
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
    const token = `palabra_${'x'.repeat(12)}`;
    const words = Array.from({ length: 12 }, (_, idx) =>
      word(idx, token, idx * 100, idx * 100 + 90),
    );
    const chunks = chunkTranscriptForTokenBudget(words, 32, 10);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flatMap((chunk) => chunk.text.split(' '))).toEqual(words.map((item) => item.word));
    for (const chunk of chunks) {
      expect(chunk.startIndex).toBeLessThanOrEqual(chunk.endIndex);
      expect(chunk.sourceStartMs).toBeLessThan(chunk.sourceEndMs);
    }
    expect(chunks[0]?.sourceStartMs).toBe(0);
    expect(chunks[chunks.length - 1]?.sourceEndMs).toBe(11 * 100 + 90);
  });

  it('falla si el presupuesto o el número de fragmentos no bastan', () => {
    const words = Array.from({ length: 40 }, (_, idx) =>
      word(idx, 'palabra', idx * 100, idx * 100 + 90),
    );
    expect(() => chunkTranscriptForTokenBudget(words, 0, 10)).toThrow();
    expect(() => chunkTranscriptForTokenBudget(words, 32, 2)).toThrow(/fragmentos/);
  });
});

describe('schemas IA', () => {
  it('valida proveedores y chat', () => {
    expect(
      CreateProviderBodySchema.parse({
        name: 'Ollama',
        type: 'ollama',
      }).contextTokens,
    ).toBe(8192);
    expect(() =>
      CreateProviderBodySchema.parse({ name: 'OpenRouter', type: 'openrouter' }),
    ).toThrow();
    expect(() =>
      CreateProviderBodySchema.parse({ name: 'Custom', type: 'custom' }),
    ).toThrow();
    expect(
      StreamChatBodySchema.parse({ messages: [{ role: 'user', content: 'hola' }] }),
    ).toMatchObject({ confirmInternet: false, rememberConsent: false });
  });

  it('valida payloads de sugerencias', () => {
    expect(
      CutsSuggestionPayloadSchema.parse({
        cuts: [
          { sourceInMs: 0, sourceOutMs: 500, title: 'a', reason: 'b', confidence: 0.5 },
          { sourceInMs: 600, sourceOutMs: 900, title: 'c', reason: 'd', confidence: 0.7 },
        ],
      }).cuts,
    ).toHaveLength(2);
    expect(() =>
      CutsSuggestionPayloadSchema.parse({
        cuts: [
          { sourceInMs: 0, sourceOutMs: 600, title: 'a', reason: 'b', confidence: 0.5 },
          { sourceInMs: 500, sourceOutMs: 900, title: 'c', reason: 'd', confidence: 0.7 },
        ],
      }),
    ).toThrow();
    expect(() =>
      CutsSuggestionPayloadSchema.parse({
        cuts: [{ sourceInMs: 500, sourceOutMs: 100, title: 'a', reason: 'b', confidence: 2 }],
      }),
    ).toThrow();
    expect(
      ClipsSuggestionPayloadSchema.parse({
        clips: [
          {
            startMs: 0,
            endMs: 1000,
            title: 'clip',
            hook: 'gancho',
            reason: 'motivo',
            confidence: 0.8,
          },
        ],
      }).clips[0]?.title,
    ).toBe('clip');
    expect(
      HookSuggestionPayloadSchema.parse({
        hooks: [{ text: 'gancho', style: 'pregunta' }],
        closing: null,
      }).closing,
    ).toBeNull();
    expect(
      TranslationSuggestionPayloadSchema.parse({
        language: 'en',
        text: 'Hello',
        paragraphs: [{ startMs: 0, endMs: 500, text: 'Hello' }],
      }).language,
    ).toBe('en');
    expect(
      OverlaysSuggestionPayloadSchema.parse({
        overlays: [
          {
            kind: 'annotation',
            startMs: 0,
            endMs: 1000,
            config: {
              shape: 'arrow',
              geometry: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 },
              color: '#f97316',
              strokeWidth: 8,
              fillOpacity: 0.2,
              animation: 'fade',
              animationMs: 200,
              zIndex: 20,
            },
          },
        ],
      }).overlays[0]?.kind,
    ).toBe('annotation');
    expect(() =>
      OverlaysSuggestionPayloadSchema.parse({
        overlays: [
          {
            kind: 'image',
            mediaId: 'm1',
            startMs: 1000,
            endMs: 500,
            config: {
              layout: 'pip',
              rect: null,
              corner: 'tr',
              opacity: 1,
              animation: 'none',
              animationMs: 0,
              loop: false,
              zIndex: 10,
            },
          },
        ],
      }),
    ).toThrow();
  });
});
