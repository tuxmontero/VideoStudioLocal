import { describe, expect, it } from 'vitest';
import { deriveTimeline } from '../src/edl/timeline.js';
import { buildExportProps } from '../src/export/props.js';
import {
  AdvancedOutputSettingsSchema,
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  DEFAULT_HOOK_CARD_SETTINGS,
} from '../src/schemas/advanced-output.js';
import {
  AutoEditConfigSchema,
  DEFAULT_AUTO_EDIT_CONFIG,
  DEFAULT_WATCH_SETTINGS,
  WatchSettingsSchema,
} from '../src/schemas/automations.js';
import { OutputSettingsSchema, UpdateOutputBodySchema } from '../src/schemas/exports.js';
import { SUBTITLE_ANIMATIONS, SubtitleStyleSchema, DEFAULT_SUBTITLE_STYLE } from '../src/schemas/subtitles.js';

const timeline = deriveTimeline(
  [{ id: 'c1', sourceInMs: 2000, sourceOutMs: 3000, enabled: true, reason: 'manual' }],
  6000,
);

describe('composición avanzada', () => {
  it('schemas: rangos y defaults retrocompatibles', () => {
    expect(AdvancedOutputSettingsSchema.parse(DEFAULT_ADVANCED_OUTPUT_SETTINGS)).toEqual(
      DEFAULT_ADVANCED_OUTPUT_SETTINGS,
    );
    const settings = OutputSettingsSchema.parse({
      subtitlesEnabled: true,
      subtitleStyle: DEFAULT_SUBTITLE_STYLE,
      audio: {
        denoise: false,
        eqCompressor: true,
        normalize: true,
        music: null,
        musicVolumeDb: -18,
        ducking: true,
        loop: true,
      },
    });
    expect(settings.advanced).toEqual(DEFAULT_ADVANCED_OUTPUT_SETTINGS);
    expect(
      UpdateOutputBodySchema.parse({ advanced: DEFAULT_ADVANCED_OUTPUT_SETTINGS }).advanced,
    ).toBeDefined();
    expect(() =>
      AdvancedOutputSettingsSchema.parse({
        ...DEFAULT_ADVANCED_OUTPUT_SETTINGS,
        transition: { type: 'fade', durationMs: 5000 },
      }),
    ).toThrow();
    expect(() =>
      AdvancedOutputSettingsSchema.parse({
        ...DEFAULT_ADVANCED_OUTPUT_SETTINGS,
        hookCard: { ...DEFAULT_HOOK_CARD_SETTINGS, text: '' },
      }),
    ).toThrow();
  });

  it('animaciones de subtítulos nuevas compatibles con estilos antiguos', () => {
    expect(SUBTITLE_ANIMATIONS).toEqual(
      expect.arrayContaining(['word', 'phrase', 'none', 'pop', 'bounce', 'karaoke']),
    );
    for (const animation of SUBTITLE_ANIMATIONS) {
      expect(SubtitleStyleSchema.parse({ ...DEFAULT_SUBTITLE_STYLE, animation }).animation).toBe(
        animation,
      );
    }
  });

  it('buildExportProps resuelve watermark, barra, gancho y transición', () => {
    const props = buildExportProps({
      timeline,
      videoUrl: '/media/proxy.mp4',
      subtitlesEnabled: false,
      style: DEFAULT_SUBTITLE_STYLE,
      mediaBaseUrl: 'http://127.0.0.1:3000',
      watermarkMediaPath: 'media/library/m1/asset.png',
      advanced: {
        transition: { type: 'fade', durationMs: 400 },
        watermark: { mediaId: 'm1', corner: 'tr', widthRatio: 0.2, opacity: 0.8, marginPx: 30 },
        progressBar: { color: '#ffffff', heightPx: 8, position: 'top', marginPx: 10 },
        hookCard: { ...DEFAULT_HOOK_CARD_SETTINGS, text: 'Gancho de prueba', durationMs: 1000 },
      },
    });
    expect(props.durationInFrames).toBe(150);
    expect(props.advanced.transition).toEqual({ type: 'fade', durationInFrames: 12 });
    expect(props.advanced.watermark).toMatchObject({
      url: 'http://127.0.0.1:3000/library/m1/asset.png',
      corner: 'tr',
    });
    expect(props.advanced.progressBar).toMatchObject({ position: 'top', heightPx: 8 });
    expect(props.advanced.hookCard).toMatchObject({
      text: 'Gancho de prueba',
      durationInFrames: 30,
    });
  });

  it('sin advanced usa defaults y sin texto de gancho no genera tarjeta', () => {
    const props = buildExportProps({
      timeline,
      videoUrl: '/media/proxy.mp4',
      subtitlesEnabled: false,
      style: DEFAULT_SUBTITLE_STYLE,
    });
    expect(props.advanced.watermark).toBeNull();
    expect(props.advanced.progressBar).toBeNull();
    expect(props.advanced.hookCard).toBeNull();
    expect(props.advanced.transition).toEqual({ type: 'none', durationInFrames: 0 });
  });
});

describe('schemas de automatizaciones', () => {
  it('autoedición y watch con defaults', () => {
    expect(AutoEditConfigSchema.parse(DEFAULT_AUTO_EDIT_CONFIG)).toEqual(DEFAULT_AUTO_EDIT_CONFIG);
    expect(
      AutoEditConfigSchema.parse({
        removeSilences: false,
        silencePreset: 'aggressive',
        removeFillers: false,
        enableSubtitles: false,
        exportAfter: true,
      }).exportAfter,
    ).toBe(true);
    expect(() => AutoEditConfigSchema.parse({ removeSilences: true })).toThrow();
    expect(WatchSettingsSchema.parse(DEFAULT_WATCH_SETTINGS)).toEqual(DEFAULT_WATCH_SETTINGS);
  });
});
