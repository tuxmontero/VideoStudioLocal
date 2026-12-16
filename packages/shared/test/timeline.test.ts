import { describe, expect, it } from 'vitest';
import {
  deriveTimeline,
  isRangeRemoved,
  mapOutputToSource,
  mapSourceToOutput,
  normalizeCuts,
  type EdlCut,
} from '../src/edl/timeline.js';
import { HealthResponseSchema } from '../src/schemas/health.js';

const cut = (over: Partial<EdlCut> = {}): EdlCut => ({
  id: 'c1',
  sourceInMs: 1000,
  sourceOutMs: 2000,
  enabled: true,
  reason: 'silence',
  ...over,
});

describe('deriveTimeline', () => {
  it('sin cortes conserva todo el vídeo', () => {
    const t = deriveTimeline([], 10_000);
    expect(t.outputDurationMs).toBe(10_000);
    expect(t.removedMs).toBe(0);
    expect(t.segments).toHaveLength(1);
    expect(t.segments[0]).toEqual({
      sourceInMs: 0,
      sourceOutMs: 10_000,
      outputInMs: 0,
      outputOutMs: 10_000,
    });
  });

  it('un corte intermedio deja dos segmentos', () => {
    const t = deriveTimeline([cut()], 10_000);
    expect(t.segments.map((s) => [s.sourceInMs, s.sourceOutMs])).toEqual([
      [0, 1000],
      [2000, 10_000],
    ]);
    expect(t.outputDurationMs).toBe(9000);
    expect(t.removedMs).toBe(1000);
  });

  it('ignora cortes deshabilitados', () => {
    const t = deriveTimeline([cut({ enabled: false })], 10_000);
    expect(t.outputDurationMs).toBe(10_000);
  });

  it('fusiona cortes solapados y contiguos', () => {
    const cuts = [
      cut({ id: 'a', sourceInMs: 1000, sourceOutMs: 2000 }),
      cut({ id: 'b', sourceInMs: 1500, sourceOutMs: 2500 }),
      cut({ id: 'c', sourceInMs: 2500, sourceOutMs: 3000 }),
    ];
    expect(normalizeCuts(cuts, 10_000)).toEqual([{ inMs: 1000, outMs: 3000 }]);
    expect(deriveTimeline(cuts, 10_000).outputDurationMs).toBe(8000);
  });

  it('recorta cortes fuera de rango y descarta los vacíos', () => {
    const cuts = [
      cut({ sourceInMs: -500, sourceOutMs: 300 }),
      cut({ id: 'empty', sourceInMs: 4000, sourceOutMs: 4000 }),
      cut({ id: 'tail', sourceInMs: 9500, sourceOutMs: 20_000 }),
    ];
    const t = deriveTimeline(cuts, 10_000);
    expect(t.removedMs).toBe(300 + 500);
    expect(t.outputDurationMs).toBe(9200);
  });

  it('un corte que cubre todo deja la salida vacía', () => {
    const t = deriveTimeline([cut({ sourceInMs: 0, sourceOutMs: 10_000 })], 10_000);
    expect(t.segments).toHaveLength(0);
    expect(t.outputDurationMs).toBe(0);
  });
});

describe('mapeo origen ↔ salida', () => {
  const t = deriveTimeline([cut()], 10_000);

  it('mapea tiempos conservados', () => {
    expect(mapSourceToOutput(t, 0)).toBe(0);
    expect(mapSourceToOutput(t, 500)).toBe(500);
    expect(mapSourceToOutput(t, 2000)).toBe(1000);
    expect(mapSourceToOutput(t, 5000)).toBe(4000);
  });

  it('devuelve null dentro de un corte', () => {
    expect(mapSourceToOutput(t, 1500)).toBeNull();
  });

  it('mapea salida a origen', () => {
    expect(mapOutputToSource(t, 1000)).toBe(2000);
    expect(mapOutputToSource(t, 4000)).toBe(5000);
  });
});

describe('isRangeRemoved (overlays huérfanos)', () => {
  const cuts = [
    cut({ id: 'a', sourceInMs: 1000, sourceOutMs: 2000 }),
    cut({ id: 'b', sourceInMs: 2000, sourceOutMs: 3000 }),
  ];

  it('detecta un rango totalmente cortado', () => {
    expect(isRangeRemoved(cuts, 1200, 2800, 10_000)).toBe(true);
  });

  it('no marca huérfano si queda algo visible', () => {
    expect(isRangeRemoved(cuts, 900, 1500, 10_000)).toBe(false);
    expect(isRangeRemoved(cuts, 2500, 4000, 10_000)).toBe(false);
  });

  it('un rango vacío se considera eliminado', () => {
    expect(isRangeRemoved(cuts, 1500, 1500, 10_000)).toBe(true);
  });
});

describe('contrato de /api/health', () => {
  it('valida una respuesta correcta', () => {
    const parsed = HealthResponseSchema.safeParse({
      ok: true,
      version: '0.0.0',
      uptimeSeconds: 12.5,
      checks: {
        database: { status: 'ok' },
        ffmpeg: { status: 'ok', detail: 'ffmpeg 7.1' },
        dataDir: { status: 'ok', detail: '/data' },
        whisper: { status: 'unknown', detail: 'sin respuesta' },
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('rechaza un estado inválido', () => {
    const parsed = HealthResponseSchema.safeParse({
      ok: true,
      version: '0.0.0',
      uptimeSeconds: 1,
      checks: {
        database: { status: 'explotando' },
        ffmpeg: { status: 'ok' },
        dataDir: { status: 'ok' },
        whisper: { status: 'ok' },
      },
    });
    expect(parsed.success).toBe(false);
  });
});