import type {
  LLMMessage,
  MediaAsset,
  SuggestedCut,
  SuggestedOverlay,
  SuggestionType,
  TranscriptWord,
} from '@videostudio/shared';
import { chunkTranscriptForTokenBudget, estimateTokens } from '@videostudio/shared';

export interface PromptContext {
  projectName: string;
  durationMs: number;
  cuts: Array<{ sourceInMs: number; sourceOutMs: number; enabled: boolean; reason: string }>;
  markers: Array<{ timeMs: number; endMs: number | null; kind: string; note: string | null }>;
  words: TranscriptWord[];
  media: MediaAsset[];
  instructions?: string;
  language?: string;
  contextTokens: number;
}

export interface PromptBatch {
  messages: LLMMessage[];
  startMs?: number;
  endMs?: number;
}

const CUTS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['cuts'],
  properties: {
    cuts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sourceInMs', 'sourceOutMs', 'title', 'reason', 'confidence'],
        properties: {
          sourceInMs: { type: 'integer', minimum: 0 },
          sourceOutMs: { type: 'integer', minimum: 0 },
          title: { type: 'string' },
          reason: { type: 'string' },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
} as const;

const CLIPS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['clips'],
  properties: {
    clips: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['startMs', 'endMs', 'title', 'hook', 'reason', 'confidence'],
        properties: {
          startMs: { type: 'integer', minimum: 0 },
          endMs: { type: 'integer', minimum: 0 },
          title: { type: 'string' },
          hook: { type: 'string' },
          reason: { type: 'string' },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
} as const;

const HOOK_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['hooks', 'closing'],
  properties: {
    hooks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'style'],
        properties: { text: { type: 'string' }, style: { type: 'string' } },
      },
    },
    closing: { type: ['string', 'null'] },
  },
} as const;

const TRANSLATION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['language', 'text', 'paragraphs'],
  properties: {
    language: { type: 'string' },
    text: { type: 'string' },
    paragraphs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['startMs', 'endMs', 'text'],
        properties: {
          startMs: { type: ['integer', 'null'] },
          endMs: { type: ['integer', 'null'] },
          text: { type: 'string' },
        },
      },
    },
  },
} as const;

const OVERLAYS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overlays'],
  properties: {
    overlays: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'startMs', 'endMs', 'config'],
        properties: {
          kind: { type: 'string', enum: ['image', 'video', 'annotation'] },
          mediaId: { type: ['string', 'null'] },
          label: { type: ['string', 'null'] },
          startMs: { type: 'integer', minimum: 0 },
          endMs: { type: 'integer', minimum: 0 },
          config: { type: 'object' },
        },
      },
    },
  },
} as const;

export function jsonSchemaFor(type: SuggestionType): Record<string, unknown> {
  switch (type) {
    case 'cuts':
      return CUTS_JSON_SCHEMA as unknown as Record<string, unknown>;
    case 'clips':
      return CLIPS_JSON_SCHEMA as unknown as Record<string, unknown>;
    case 'hook':
      return HOOK_JSON_SCHEMA as unknown as Record<string, unknown>;
    case 'translation':
      return TRANSLATION_JSON_SCHEMA as unknown as Record<string, unknown>;
    case 'overlays':
      return OVERLAYS_JSON_SCHEMA as unknown as Record<string, unknown>;
  }
}

const formatWords = (words: readonly TranscriptWord[]): string =>
  words
    .map((word) => `${word.startMs}-${word.endMs}:${word.word}${word.isFiller ? '[muletilla]' : ''}`)
    .join(' ');

const cutsSummary = (cuts: PromptContext['cuts']): string =>
  cuts.length
    ? cuts
        .map((cut) => `${cut.sourceInMs}-${cut.sourceOutMs} ms (${cut.reason})${cut.enabled ? '' : ' [inactivo]'}`)
        .join(', ')
    : 'ninguno';

const markersSummary = (markers: PromptContext['markers']): string =>
  markers.length
    ? markers
        .map(
          (marker) =>
            `${marker.timeMs}${marker.endMs !== null ? `-${marker.endMs}` : ''} ms ${marker.kind}${marker.note ? ` (${marker.note})` : ''}`,
        )
        .join(', ')
    : 'ninguno';

const mediaSummary = (media: readonly MediaAsset[]): string =>
  media.length
    ? media
        .map(
          (item) =>
            `${item.id} [${item.kind}] ${item.originalName} ${item.width}x${item.height}${item.durationMs ? ` ${item.durationMs} ms` : ''}`,
        )
        .join('; ')
    : 'biblioteca vacía (solo puedes proponer anotaciones)';

const formatTime = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

const budgetForChunks = (contextTokens: number): number =>
  Math.max(128, Math.floor(Math.max(512, contextTokens - 1500) / 3));

const baseContextHeader = (context: PromptContext, range?: { startMs: number; endMs: number }): string =>
  [
    `Proyecto: ${context.projectName}`,
    `Duración del original: ${context.durationMs} ms (${formatTime(context.durationMs)})`,
    range ? `Fragmento de transcripción: ${range.startMs}-${range.endMs} ms` : '',
    `Cortes EDL actuales: ${cutsSummary(context.cuts)}`,
    `Marcadores: ${markersSummary(context.markers)}`,
    context.instructions ? `Instrucciones adicionales de la persona usuaria: ${context.instructions}` : '',
  ]
    .filter(Boolean)
    .join('\n');

const systemPromptFor = (type: SuggestionType): string => {
  const common =
    'Eres un asistente de edición de monólogos verticales en español. ' +
    'Trabajas en local. Los tiempos SIEMPRE están en milisegundos del vídeo ORIGINAL (source time), nunca en tiempo de salida. ' +
    'No inventes rangos fuera de la duración indicada. Responde SIEMPRE con JSON estricto según el esquema, sin markdown.';
  switch (type) {
    case 'cuts':
      return (
        common +
        ' Propón cortes para quitar tomas flojas, repeticiones, digresiones o frases que no aportan. ' +
        'Cada corte debe tener sourceOutMs > sourceInMs, dentro de [0, duración], sin solaparse entre sí, y no debe caer entero en cortes activos existentes. ' +
        'Devuelve como máximo 20 cortes: {"cuts":[{"sourceInMs":0,"sourceOutMs":1000,"title":"...","reason":"...","confidence":0.8}]}'
      );
    case 'clips':
      return (
        common +
        ' Propón entre 1 y 10 fragmentos cortos (30-90 s como referencia) con gancho para Reels/TikTok/Shorts. ' +
        'Cada clip debe tener endMs > startMs dentro de [0, duración]. ' +
        'Devuelve {"clips":[{"startMs":0,"endMs":30000,"title":"...","hook":"...","reason":"...","confidence":0.8}]}'
      );
    case 'hook':
      return (
        common +
        ' Propón 2-5 ganchos alternativos de apertura y un cierre (o null) para el fragmento dado. ' +
        'Devuelve {"hooks":[{"text":"...","style":"pregunta|dato|polemica|historia"}],"closing":"..."}'
      );
    case 'translation':
      return (
        common +
        ' Traduce el texto dado al idioma pedido manteniendo el sentido natural y los rangos de tiempo cuando existan. ' +
        'Devuelve {"language":"código","text":"texto completo","paragraphs":[{"startMs":0,"endMs":1000,"text":"..."}]}. Conserva el idioma original si no se indica otro.'
      );
    case 'overlays':
      return (
        common +
        ' Propón entre 1 y 10 overlays (anotaciones vectoriales o medios de la biblioteca) que refuercen el monólogo en momentos concretos. ' +
        "Para anotaciones usa config de AnnotationConfig {shape:'arrow'|'circle'|'rectangle'|'underline'|'highlight', geometry:{x1,y1,x2,y2} en 0..1, color #rrggbb, strokeWidth 1-40, fillOpacity 0-1, animation:'none'|'fade'|'slide_up'|'pop', animationMs 0-2000, zIndex 0-100}. " +
        "Para medios usa un mediaId existente de la biblioteca y config MediaOverlayConfig {layout:'fullscreen'|'pip'|'split_top'|'split_bottom'|'free', rect:null|{x,y,width,height} 0..1, corner:null|'tl'|'tr'|'bl'|'br', opacity 0-1, animation, animationMs, loop:boolean, zIndex}. " +
        'Devuelve {"overlays":[{"kind":"annotation","mediaId":null,"label":"...","startMs":0,"endMs":1000,"config":{"shape":"arrow","geometry":{"x1":0.2,"y1":0.3,"x2":0.5,"y2":0.2},"color":"#f97316","strokeWidth":10,"fillOpacity":0.25,"animation":"fade","animationMs":250,"zIndex":30}}]}'
      );
  }
};

function chunkedBatches(
  type: SuggestionType,
  context: PromptContext,
  extra: string,
  minChunks?: number,
): PromptBatch[] {
  const chunks = chunkTranscriptForTokenBudget(
    context.words,
    budgetForChunks(context.contextTokens),
    10,
  );
  return chunks.map((chunk) => ({
    startMs: chunk.sourceStartMs,
    endMs: chunk.sourceEndMs,
    messages: [
      { role: 'system', content: systemPromptFor(type) },
      {
        role: 'user',
        content: [
          baseContextHeader(context, { startMs: chunk.sourceStartMs, endMs: chunk.sourceEndMs }),
          extra,
          `Transcripción del fragmento (start-end:palabra):\n${chunk.text ? wordsText(context.words, chunk.startIndex, chunk.endIndex) : ''}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
  }));
}

function wordsText(words: readonly TranscriptWord[], startIdx: number, endIdx: number): string {
  return formatWords(words.filter((word) => word.idx >= startIdx && word.idx <= endIdx));
}

export function requireWordsFor(nonEmpty: readonly unknown[], message: string): void {
  if (nonEmpty.length === 0) throw new Error(message);
}

export function buildPromptBatches(type: SuggestionType, context: PromptContext): PromptBatch[] {
  switch (type) {
    case 'cuts':
      return chunkedBatches(
        'cuts',
        context,
        'Propón cortes solo para el fragmento siguiente. Usa tiempos absolutos del original.',
      );
    case 'clips':
      return chunkedBatches(
        'clips',
        context,
        'Propón clips solo dentro del fragmento siguiente. Usa tiempos absolutos del original.',
      );
    case 'hook':
      return chunkedBatches(
        'hook',
        context,
        'Propón ganchos/cierre a partir del fragmento siguiente.',
      );
    case 'overlays':
      return chunkedBatches(
        'overlays',
        context,
        `Biblioteca de medios disponible (usa SOLO estos mediaId para kind image/video): ${mediaSummary(context.media)}. Propón overlays para el fragmento siguiente.`,
      );
    case 'translation': {
      const language = context.language?.trim() || 'inglés';
      if (context.words.length > 0) {
        const chunks = chunkTranscriptForTokenBudget(
          context.words,
          budgetForChunks(context.contextTokens),
          10,
        );
        return chunks.map((chunk) => ({
          startMs: chunk.sourceStartMs,
          endMs: chunk.sourceEndMs,
          messages: [
            { role: 'system', content: systemPromptFor('translation') },
            {
              role: 'user',
              content: [
                baseContextHeader(context, { startMs: chunk.sourceStartMs, endMs: chunk.sourceEndMs }),
                `Idioma destino: ${language}`,
                `Transcripción del fragmento (start-end:palabra):\n${wordsText(context.words, chunk.startIndex, chunk.endIndex)}`,
              ].join('\n\n'),
            },
          ],
        }));
      }
      const raw = (context.instructions ?? '').trim();
      if (!raw) throw new Error('No hay transcripción ni texto que traducir.');
      const maxChars = Math.max(800, Math.floor(Math.max(512, context.contextTokens - 1580) * 0.8) * 4);
      const parts: string[] = [];
      let rest = raw;
      while (rest.length > 0) {
        if (rest.length <= maxChars) {
          parts.push(rest);
          break;
        }
        let cut = rest.lastIndexOf('\n', maxChars);
        if (cut < maxChars * 0.4) cut = rest.lastIndexOf(' ', maxChars);
        if (cut < maxChars * 0.4) cut = maxChars;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      return parts.map((part) => ({
        messages: [
          { role: 'system', content: systemPromptFor('translation') },
          {
            role: 'user',
            content: [`Idioma destino: ${language}`, `Texto a traducir:\n${part}`].join('\n\n'),
          },
        ],
      }));
    }
  }
}

export function mergeChunkPayloads(type: SuggestionType, payloads: unknown[]): unknown {
  switch (type) {
    case 'cuts': {
      const cuts = payloads.flatMap((payload) => (payload as { cuts: SuggestedCut[] }).cuts);
      return { cuts: cuts.slice(0, 20) };
    }
    case 'clips': {
      const clips = payloads.flatMap(
        (payload) => (payload as { clips: Array<Record<string, unknown>> }).clips,
      );
      return { clips: clips.slice(0, 10) };
    }
    case 'overlays': {
      const overlays = payloads.flatMap(
        (payload) => (payload as { overlays: SuggestedOverlay[] }).overlays,
      );
      return { overlays: overlays.slice(0, 10) };
    }
    case 'hook': {
      const hooks: Array<{ text: string; style: string }> = [];
      let closing: string | null = null;
      for (const payload of payloads) {
        const item = payload as {
          hooks: Array<{ text: string; style: string }>;
          closing: string | null;
        };
        for (const hook of item.hooks) {
          if (!hooks.some((existing) => existing.text === hook.text) && hooks.length < 5) {
            hooks.push(hook);
          }
        }
        if (!closing && item.closing) closing = item.closing;
      }
      return { hooks, closing };
    }
    case 'translation': {
      const items = payloads as Array<{
        language: string;
        text: string;
        paragraphs: Array<{ startMs: number | null; endMs: number | null; text: string }>;
      }>;
      const language = items[0]?.language ?? 'unknown';
      const paragraphs = items.flatMap((item) => item.paragraphs);
      const text = items.map((item) => item.text).join('\n\n');
      return { language, text, paragraphs };
    }
  }
}

export function estimatePromptTokens(messages: LLMMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
}
