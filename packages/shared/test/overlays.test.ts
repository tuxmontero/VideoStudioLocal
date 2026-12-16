import { describe, expect, it } from 'vitest';
import { deriveTimeline, mapRangeToOutput, type EdlCut } from '../src/edl/timeline.js';
import { buildExportProps } from '../src/export/props.js';
import {
  AnnotationConfigSchema,
  CreateOverlayBodySchema,
  DEFAULT_ANNOTATION_CONFIG,
  DEFAULT_MEDIA_OVERLAY_CONFIG,
  MediaOverlayConfigSchema,
} from '../src/schemas/overlays.js';
import { DEFAULT_SUBTITLE_STYLE } from '../src/schemas/subtitles.js';
import { computeOverlayState, resolveWordAnchor } from '../src/overlays/resolve.js';

const cuts: EdlCut[] = [
  { id: 'c1', sourceInMs: 2000, sourceOutMs: 4000, enabled: true, reason: 'manual' },
];
const timeline = deriveTimeline(cuts, 8000);

const word = (idx: number, text: string, startMs: number, endMs: number) => ({
  idx,
  word: text,
  startMs,
  endMs,
  probability: 0.9,
  isFiller: false,
});

describe('mapRangeToOutput', () => {
  it('dentro de un segmento, a caballo de un corte y entero en un corte', () => {
    expect(mapRangeToOutput(timeline, 500, 1500)).toEqual({ startMs: 500, endMs: 1500 });
    expect(mapRangeToOutput(timeline, 1000, 5000)).toEqual({ startMs: 1000, endMs: 3000 });
    expect(mapRangeToOutput(timeline, 2500, 3500)).toBeNull();
    expect(mapRangeToOutput(timeline, 7000, 9000)).toEqual({ startMs: 5000, endMs: 6000 });
  });
});

describe('computeOverlayState', () => {
  const base = {
    anchorKind: 'time' as const,
    wordStartIdx: null,
    wordEndIdx: null,
    sourceStartMs: 500,
    sourceEndMs: 1500,
    kind: 'image' as const,
    mediaId: 'media-1',
  };
  const context = {
    timeline,
    cuts,
    sourceDurationMs: 8000,
    mediaIds: new Set(['media-1']),
  };

  it('visible con ventana de salida', () => {
    const state = computeOverlayState(base, context);
    expect(state.orphaned).toBe(false);
    expect(state.outputWindow).toEqual({ startMs: 500, endMs: 1500 });
  });

  it('a caballo de un corte se compacta en la salida', () => {
    const state = computeOverlayState({ ...base, sourceStartMs: 1000, sourceEndMs: 5000 }, context);
    expect(state.orphaned).toBe(false);
    expect(state.outputWindow).toEqual({ startMs: 1000, endMs: 3000 });
  });

  it('entero dentro de un corte queda huérfano con razón anchor_cut', () => {
    const state = computeOverlayState({ ...base, sourceStartMs: 2500, sourceEndMs: 3500 }, context);
    expect(state).toMatchObject({ orphaned: true, orphanReason: 'anchor_cut', outputWindow: null });
  });

  it('medio ausente queda huérfano con media_missing', () => {
    const state = computeOverlayState({ ...base, mediaId: null }, context);
    expect(state).toMatchObject({ orphaned: true, orphanReason: 'media_missing' });
  });

  it('ancla a palabras se re-resuelve y tolera re-transcripción por rango guardado', () => {
    const words = [word(0, 'hola', 500, 900), word(1, 'mundo', 1000, 1400)];
    const anchor = {
      ...base,
      anchorKind: 'words' as const,
      wordStartIdx: 0,
      wordEndIdx: 1,
      sourceStartMs: 500,
      sourceEndMs: 1400,
    };
    expect(resolveWordAnchor(words, anchor)).toEqual({ sourceStartMs: 500, sourceEndMs: 1400 });

    // Tras re-transcribir los índices existen pero no solapan: se usa el respaldo.
    const otherWords = [word(0, 'otra', 5000, 5400), word(1, 'cosa', 5500, 5800)];
    expect(resolveWordAnchor(otherWords, anchor)).toEqual({
      sourceStartMs: 500,
      sourceEndMs: 1400,
    });
    const state = computeOverlayState(anchor, { ...context, words: otherWords });
    expect(state.orphaned).toBe(false);
    expect(state.outputWindow).toEqual({ startMs: 500, endMs: 1400 });
  });
});

describe('buildExportProps con overlays', () => {
  const overlayBase = {
    outputWindow: { startMs: 500, endMs: 1500 },
    orphaned: false,
    mediaPath: 'media/library/m1/asset.png',
    mediaDurationMs: null,
    config: { ...DEFAULT_MEDIA_OVERLAY_CONFIG, layout: 'pip' as const, zIndex: 10 },
  };

  it('convierte ventanas a frames, ordena por zIndex y omite huérfanos', () => {
    const props = buildExportProps({
      timeline,
      videoUrl: '/media/proxy.mp4',
      subtitlesEnabled: false,
      style: DEFAULT_SUBTITLE_STYLE,
      mediaBaseUrl: 'http://127.0.0.1:3000',
      overlays: [
        {
          id: 'b',
          kind: 'image',
          mediaPath: 'media/library/m2/asset.png',
          mediaDurationMs: null,
          outputWindow: { startMs: 1000, endMs: 2000 },
          orphaned: false,
          config: { ...DEFAULT_MEDIA_OVERLAY_CONFIG, zIndex: 30 },
        },
        {
          id: 'a',
          kind: 'image',
          ...overlayBase,
        },
        {
          id: 'orphan',
          kind: 'image',
          mediaPath: 'media/library/m3/asset.png',
          mediaDurationMs: null,
          outputWindow: null,
          orphaned: true,
          config: { ...DEFAULT_MEDIA_OVERLAY_CONFIG },
        },
        {
          id: 'ann',
          kind: 'annotation',
          mediaPath: null,
          mediaDurationMs: null,
          outputWindow: { startMs: 0, endMs: 800 },
          orphaned: false,
          config: { ...DEFAULT_ANNOTATION_CONFIG },
        },
      ],
    });
    expect(props.overlays.map((item) => item.id)).toEqual(['a', 'ann', 'b']);
    expect(props.overlays.find((item) => item.id === 'a')).toMatchObject({
      mediaUrl: 'http://127.0.0.1:3000/library/m1/asset.png',
      fromFrame: 15,
      durationInFrames: 30,
    });
    expect(props.overlays.find((item) => item.id === 'ann')?.mediaUrl).toBeNull();
    expect(props.overlays.some((item) => item.id === 'orphan')).toBe(false);
  });

  it('un clip con loop guarda su duración en frames', () => {
    const props = buildExportProps({
      timeline,
      videoUrl: '/media/proxy.mp4',
      subtitlesEnabled: false,
      style: DEFAULT_SUBTITLE_STYLE,
      overlays: [
        {
          id: 'v',
          kind: 'video',
          mediaPath: 'media/library/v1/asset.mp4',
          mediaDurationMs: 2000,
          outputWindow: { startMs: 0, endMs: 4000 },
          orphaned: false,
          config: { ...DEFAULT_MEDIA_OVERLAY_CONFIG, loop: true },
        },
      ],
    });
    expect(props.overlays[0]).toMatchObject({
      mediaUrl: '/library/v1/asset.mp4',
      loopDurationInFrames: 60,
      durationInFrames: 120,
    });
  });
});

describe('schemas de overlays', () => {
  it('valida configs y cuerpos de creación', () => {
    expect(MediaOverlayConfigSchema.parse(DEFAULT_MEDIA_OVERLAY_CONFIG)).toEqual(
      DEFAULT_MEDIA_OVERLAY_CONFIG,
    );
    expect(AnnotationConfigSchema.parse(DEFAULT_ANNOTATION_CONFIG)).toEqual(
      DEFAULT_ANNOTATION_CONFIG,
    );
    expect(
      CreateOverlayBodySchema.parse({
        kind: 'annotation',
        anchor: { anchorKind: 'time', sourceStartMs: 0, sourceEndMs: 1000 },
        config: DEFAULT_ANNOTATION_CONFIG,
      }).kind,
    ).toBe('annotation');
    expect(() =>
      CreateOverlayBodySchema.parse({
        kind: 'image',
        mediaId: 'm1',
        anchor: { anchorKind: 'time', sourceStartMs: 1000, sourceEndMs: 500 },
        config: DEFAULT_MEDIA_OVERLAY_CONFIG,
      }),
    ).toThrow();
    expect(() =>
      AnnotationConfigSchema.parse({
        ...DEFAULT_ANNOTATION_CONFIG,
        geometry: { x1: 0.2, y1: 0.2, x2: 0.2, y2: 0.2 },
      }),
    ).toThrow();
  });
});
