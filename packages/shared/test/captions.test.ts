import { describe, expect, it } from 'vitest';
import { AudioSettingsSchema, DEFAULT_AUDIO_SETTINGS, MUSIC_EXTENSIONS } from '../src/audio/settings.js';
import { parseLoudnormJson } from '../src/audio/loudnorm.js';
import { buildExportProps } from '../src/export/props.js';
import { CreateExportBodySchema } from '../src/schemas/exports.js';
import {
  DEFAULT_SUBTITLE_STYLE,
  SUBTITLE_PRESET_NAMES,
  SUBTITLE_PRESETS,
  SubtitleStyleSchema,
} from '../src/schemas/subtitles.js';
import { buildCaptionCues, mapWordsToOutput } from '../src/subtitles/captions.js';
import { deriveTimeline } from '../src/edl/timeline.js';

const word = (idx: number, text: string, startMs: number, endMs: number, isFiller = false) => ({
  idx,
  word: text,
  startMs,
  endMs,
  probability: 0.9,
  isFiller,
});

// Timeline de 6 s: dos segmentos conservados (0-2 s y 4-8 s del original).
const timeline = {
  segments: [
    { sourceInMs: 0, sourceOutMs: 2000, outputInMs: 0, outputOutMs: 2000 },
    { sourceInMs: 4000, sourceOutMs: 8000, outputInMs: 2000, outputOutMs: 6000 },
  ],
};

describe('mapWordsToOutput', () => {
  it('remapea tramos conservados y descarta palabras cortadas', () => {
    const mapped = mapWordsToOutput(
      [
        word(0, 'uno', 500, 900),
        word(1, 'cortada', 2500, 2800),
        word(2, 'borde', 1800, 2300),
        word(3, 'despues', 4200, 4500),
      ],
      timeline,
    );
    expect(mapped.map((item) => [item.word, item.startMs, item.endMs])).toEqual([
      ['uno', 500, 900],
      ['borde', 1800, 2000],
      ['despues', 2200, 2500],
    ]);
  });

  it('sin palabras devuelve lista vacía', () => {
    expect(mapWordsToOutput([], timeline)).toEqual([]);
  });
});

describe('buildCaptionCues', () => {
  it('agrupa por límite de palabras, frase y pausa en tiempo de salida', () => {
    const cues = buildCaptionCues(
      [
        word(0, 'Hola', 0, 200),
        word(1, 'esto', 250, 450),
        word(2, 'es.', 500, 700),
        word(3, 'Cortada', 2500, 2800),
        word(4, 'Sigue', 4200, 4500),
        word(5, 'aquí', 4600, 4900),
      ],
      timeline,
      { maxWordsPerLine: 2, maxChars: 40 },
      { maxGapMs: 500 },
    );
    expect(cues.map((cue) => cue.text)).toEqual(['Hola esto', 'es.', 'Sigue aquí']);
    expect(cues[1]).toMatchObject({ startMs: 500, endMs: 700 });
    expect(cues[2]).toMatchObject({ startMs: 2200, endMs: 2900 });
    expect(cues[2]?.words).toHaveLength(2);
  });

  it('respeta maxChars', () => {
    const cues = buildCaptionCues(
      [
        word(0, 'transcripción', 0, 400),
        word(1, 'larguísima', 400, 800),
      ],
      { segments: [{ sourceInMs: 0, sourceOutMs: 1000, outputInMs: 0, outputOutMs: 1000 }] },
      { maxWordsPerLine: 4, maxChars: 14 },
    );
    expect(cues).toHaveLength(2);
  });
});

describe('buildExportProps', () => {
  it('convierte la timeline a frames a 30 fps de forma determinista', () => {
    const full = deriveTimeline(
      [{ id: 'c1', sourceInMs: 2000, sourceOutMs: 4000, enabled: true, reason: 'manual' }],
      8000,
    );
    const props = buildExportProps({
      timeline: full,
      videoUrl: '/media/x/proxy.mp4',
      words: [word(0, 'hola', 500, 900), word(1, 'fuera', 2500, 2800)],
      subtitlesEnabled: true,
      style: DEFAULT_SUBTITLE_STYLE,
    });
    expect(props.fps).toBe(30);
    expect(props.width).toBe(1080);
    expect(props.height).toBe(1920);
    expect(props.segments).toHaveLength(2);
    expect(props.segments[0]).toMatchObject({
      src: '/media/x/proxy.mp4',
      sourceStartFrame: 0,
      fromFrame: 0,
      durationInFrames: 60,
    });
    expect(props.segments[1]).toMatchObject({
      sourceStartFrame: 120,
      fromFrame: 60,
      durationInFrames: 120,
    });
    expect(props.durationInFrames).toBe(180);
    expect(props.captions.map((cue) => cue.text)).toEqual(['hola']);
    expect(props.muted).toBe(false);
  });

  it('sin subtítulos no genera cues y acepta muted para el render', () => {
    const props = buildExportProps({
      timeline,
      videoUrl: 'http://127.0.0.1:3000/original/x/original.mp4',
      words: [word(0, 'hola', 500, 900)],
      subtitlesEnabled: false,
      style: DEFAULT_SUBTITLE_STYLE,
      muted: true,
    });
    expect(props.captions).toEqual([]);
    expect(props.muted).toBe(true);
    expect(props.subtitlesEnabled).toBe(false);
  });
});

describe('loudnorm', () => {
  const block = `[Parsed_loudnorm_0 @ 0x1]
{
  "input_i" : "-27.29",
  "input_tp" : "-22.43",
  "input_lra" : "0.14",
  "input_thresh" : "-37.43",
  "output_i" : "-14.00",
  "target_offset" : "0.28"
}`;

  it('parsea el bloque JSON con ruido alrededor', () => {
    expect(parseLoudnormJson(`linea previa\n${block}\nfinal`)).toEqual({
      inputI: -27.29,
      inputTp: -22.43,
      inputLra: 0.14,
      inputThresh: -37.43,
      targetOffset: 0.28,
    });
  });

  it('devuelve null con -inf, JSON roto o sin bloque', () => {
    expect(parseLoudnormJson('{ "input_i" : "-inf", "input_tp" : "-inf", "input_lra" : "0", "input_thresh" : "-inf" }')).toBeNull();
    expect(parseLoudnormJson('{roto')).toBeNull();
    expect(parseLoudnormJson('sin nada')).toBeNull();
  });
});

describe('contratos F4', () => {
  it('los presets de subtítulos pasan el schema', () => {
    for (const name of SUBTITLE_PRESET_NAMES) {
      expect(SubtitleStyleSchema.parse(SUBTITLE_PRESETS[name].style)).toEqual(SUBTITLE_PRESETS[name].style);
    }
    expect(() => SubtitleStyleSchema.parse({ ...DEFAULT_SUBTITLE_STYLE, color: 'rojo' })).toThrow();
  });

  it('audio por defecto y formatos de música', () => {
    expect(AudioSettingsSchema.parse(DEFAULT_AUDIO_SETTINGS)).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(MUSIC_EXTENSIONS).toContain('.mp3');
    expect(CreateExportBodySchema.parse({})).toEqual({ format: 'h264' });
  });
});
