import { describe, expect, it } from 'vitest';
import { clampMarkersToDuration } from '../src/recording/timeline.js';
import { CreateMarkerBodySchema, UpdateMarkerBodySchema } from '../src/schemas/markers.js';
import {
  CreateRecordingResponseSchema,
  FinishRecordingBodySchema,
} from '../src/schemas/recordings.js';
import { CreateScriptBodySchema, UpdateScriptBodySchema } from '../src/schemas/scripts.js';

describe('clampMarkersToDuration', () => {
  it('normaliza notas y rangos y recorta a la duración', () => {
    expect(
      clampMarkersToDuration(
        [
          { kind: 'note', timeMs: 1500, note: '  mirar cámara  ' },
          { kind: 'retake', timeMs: 1000, endMs: 3000 },
          { kind: 'retake', timeMs: 4000, endMs: 4500, note: null },
        ],
        4200,
      ),
    ).toEqual([
      { kind: 'note', timeMs: 1500, endMs: null, note: 'mirar cámara' },
      { kind: 'retake', timeMs: 1000, endMs: 3000, note: null },
      { kind: 'retake', timeMs: 4000, endMs: 4200, note: null },
    ]);
  });

  it('rechaza negativos y rangos invertidos, y colapsa rangos vacíos', () => {
    expect(() => clampMarkersToDuration([{ kind: 'note', timeMs: -1 }], 1000)).toThrow();
    expect(() =>
      clampMarkersToDuration([{ kind: 'retake', timeMs: 500, endMs: 400 }], 1000),
    ).toThrow();
    expect(() =>
      clampMarkersToDuration([{ kind: 'retake', timeMs: 500, endMs: 500 }], 1000),
    ).toThrow();
    expect(
      clampMarkersToDuration([{ kind: 'retake', timeMs: 500, endMs: 900 }], 500),
    ).toEqual([{ kind: 'retake', timeMs: 500, endMs: null, note: null }]);
    expect(clampMarkersToDuration([], 1000)).toEqual([]);
  });

  it('acota un marcador que se pasa unos ms del final de la grabación', () => {
    expect(clampMarkersToDuration([{ kind: 'note', timeMs: 10080 }], 10000)).toEqual([
      { kind: 'note', timeMs: 10000, endMs: null, note: null },
    ]);
  });
});

describe('schemas F5', () => {
  it('marcadores puntuales y con rango', () => {
    expect(CreateMarkerBodySchema.parse({ timeMs: 100 }).kind).toBe('note');
    expect(
      CreateMarkerBodySchema.parse({ kind: 'retake', timeMs: 100, endMs: 500 }).endMs,
    ).toBe(500);
    expect(() => CreateMarkerBodySchema.parse({ timeMs: 500, endMs: 100 })).toThrow();
    expect(UpdateMarkerBodySchema.parse({ note: 'hola' })).toEqual({ note: 'hola' });
    expect(() => UpdateMarkerBodySchema.parse({})).toThrow();
  });

  it('finish de grabación y guiones', () => {
    expect(FinishRecordingBodySchema.parse({})).toEqual({
      markers: [],
      createProject: true,
    });
    expect(
      FinishRecordingBodySchema.parse({
        originalName: 'toma.webm',
        markers: [{ kind: 'retake', timeMs: 100, endMs: 200 }],
      }).markers,
    ).toHaveLength(1);
    expect(
      CreateRecordingResponseSchema.parse({ id: 'r1', maxBytes: 100, chunkBytesMax: 50 }).id,
    ).toBe('r1');
    expect(CreateScriptBodySchema.parse({ title: 'Gancho', body: 'Hola' }).body).toBe('Hola');
    expect(() => CreateScriptBodySchema.parse({ title: '', body: 'x' })).toThrow();
    expect(UpdateScriptBodySchema.parse({ title: 'Nuevo' })).toEqual({ title: 'Nuevo' });
  });
});
