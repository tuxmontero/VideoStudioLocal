import { describe, expect, it } from 'vitest';
import {
  MIN_CUT_MS,
  SILENCE_PRESETS,
  parseMeanVolume,
  parseSilenceOutput,
  pickAnalysisGain,
  planSilenceCuts,
} from '../src/edl/silence.js';

const stderr = [
  '[silencedetect @ 0x55] silence_start: 0',
  '[silencedetect @ 0x55] silence_end: 1.5 | silence_duration: 1.5',
  '[silencedetect @ 0x55] silence_start: 4.25',
  '[silencedetect @ 0x55] silence_end: 6.75 | silence_duration: 2.5',
  '[out#0/null @ 0x55] video:0kB audio:10kB',
].join('\n');

describe('parseSilenceOutput', () => {
  it('empareja start y end en milisegundos', () => {
    expect(parseSilenceOutput(stderr)).toEqual([
      { startMs: 0, endMs: 1500 },
      { startMs: 4250, endMs: 6750 },
    ]);
  });

  it('cierra un silencio final sin `silence_end` con la duración del original', () => {
    const open = '[silencedetect @ 0x1] silence_start: 9.5';
    expect(parseSilenceOutput(open, 12_000)).toEqual([{ startMs: 9500, endMs: 12_000 }]);
    // Sin duración no se inventa el final.
    expect(parseSilenceOutput(open)).toEqual([]);
  });

  it('no duplica un rango por dos `silence_start` seguidos', () => {
    const repeated = [
      'silence_start: 1.0',
      'silence_start: 2.0',
      'silence_end: 3.0 | silence_duration: 1.0',
    ].join('\n');
    expect(parseSilenceOutput(repeated)).toEqual([{ startMs: 2000, endMs: 3000 }]);
  });

  it('devuelve vacío si FFmpeg no reporta nada', () => {
    expect(parseSilenceOutput('frame=  10 fps=0.0')).toEqual([]);
  });
});

describe('parseMeanVolume', () => {
  it('lee el nivel medio de volumedetect', () => {
    const log = '[Parsed_volumedetect_0 @ 0x1] mean_volume: -31.4 dB';
    expect(parseMeanVolume(log)).toBe(-31.4);
    expect(parseMeanVolume('sin nivel')).toBeNull();
  });
});

describe('pickAnalysisGain', () => {
  it('no toca la ganancia si el nivel es razonable', () => {
    expect(pickAnalysisGain(-20)).toBe(0);
    expect(pickAnalysisGain(-44.9)).toBe(0);
  });

  it('sube hasta -35 dB cuando la grabación es muy baja', () => {
    expect(pickAnalysisGain(-50)).toBe(15);
    expect(pickAnalysisGain(-95)).toBe(40);
  });

  it('sin dato no inventa ganancia', () => {
    expect(pickAnalysisGain(null)).toBe(0);
  });
});

describe('planSilenceCuts', () => {
  const options = { paddingMs: 100, sourceDurationMs: 10_000 };

  it('aplica el padding al crear el corte', () => {
    expect(planSilenceCuts([{ startMs: 2000, endMs: 4000 }], options)).toEqual([
      { sourceInMs: 2100, sourceOutMs: 3900 },
    ]);
  });

  it('nunca genera un corte fuera de los límites del vídeo', () => {
    // Sin padding los extremos se conservan tal cual.
    expect(
      planSilenceCuts(
        [
          { startMs: 0, endMs: 500 },
          { startMs: 9500, endMs: 10_000 },
        ],
        { ...options, paddingMs: 0 },
      ),
    ).toEqual([
      { sourceInMs: 0, sourceOutMs: 500 },
      { sourceInMs: 9500, sourceOutMs: 10_000 },
    ]);

    // Con padding grande ambos quedarían invertidos: se descartan.
    expect(
      planSilenceCuts(
        [
          { startMs: 0, endMs: 500 },
          { startMs: 9500, endMs: 10_000 },
        ],
        { ...options, paddingMs: 1000 },
      ),
    ).toEqual([]);
  });

  it('descarta cortes por debajo del mínimo audible', () => {
    expect(planSilenceCuts([{ startMs: 2000, endMs: 2150 }], options)).toEqual([]);
    const justAbove = planSilenceCuts(
      [{ startMs: 2000, endMs: 2000 + MIN_CUT_MS + 200 }],
      { ...options, paddingMs: 0 },
    );
    expect(justAbove).toHaveLength(1);
  });

  it('fusiona rangos solapados en un solo corte', () => {
    expect(
      planSilenceCuts(
        [
          { startMs: 2000, endMs: 3500 },
          { startMs: 3000, endMs: 4000 },
        ],
        options,
      ),
    ).toEqual([{ sourceInMs: 2100, sourceOutMs: 3900 }]);
  });

  it('los presets son progresivamente más agresivos', () => {
    expect(SILENCE_PRESETS.soft.minDurationMs).toBeGreaterThan(
      SILENCE_PRESETS.normal.minDurationMs,
    );
    expect(SILENCE_PRESETS.normal.minDurationMs).toBeGreaterThan(
      SILENCE_PRESETS.aggressive.minDurationMs,
    );
    expect(SILENCE_PRESETS.soft.paddingMs).toBeGreaterThan(SILENCE_PRESETS.aggressive.paddingMs);
  });
});