import { describe, expect, it } from 'vitest';
import { parseFfprobeJson, parseFrameRate } from '../src/media/ffprobe.js';
import { originalRelativePath, resolveSafePath } from '../src/media/paths.js';

describe('resolveSafePath', () => {
  it('acepta rutas relativas dentro de la raíz', () => {
    expect(resolveSafePath('/data', 'uploads/x/original.mp4')).toBe('/data/uploads/x/original.mp4');
  });

  it('rechaza traversal, rutas absolutas y bytes nulos', () => {
    expect(() => resolveSafePath('/data', '../etc/passwd')).toThrow(/fuera/);
    expect(() => resolveSafePath('/data', 'uploads/../../x')).toThrow(/fuera/);
    expect(() => resolveSafePath('/data', '/etc/passwd')).toThrow(/fuera/);
    expect(() => resolveSafePath('/data', 'uploads/\0x')).toThrow(/nulos/);
    expect(() => resolveSafePath('/data', '')).toThrow(/vacía/);
  });

  it('construye la ruta del original con su extensión en minúsculas', () => {
    expect(originalRelativePath('abc', 'Toma.MOV')).toBe('uploads/abc/original.mov');
  });
});

describe('parseFfprobeJson', () => {
  it('extrae duración, dimensiones, fps, códecs y rotación', () => {
    const probe = parseFfprobeJson(
      JSON.stringify({
        streams: [
          {
            codec_type: 'video',
            codec_name: 'h264',
            width: 1080,
            height: 1920,
            avg_frame_rate: '30000/1001',
            side_data_list: [{ rotation: -90 }],
          },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
        format: { duration: '12.345' },
      }),
    );

    expect(probe).toMatchObject({
      durationMs: 12345,
      width: 1080,
      height: 1920,
      fps: 29.97,
      videoCodec: 'h264',
      audioCodec: 'aac',
      rotation: -90,
    });
  });

  it('tolera vídeos sin audio ni metadatos de duración', () => {
    const probe = parseFfprobeJson(
      JSON.stringify({ streams: [{ codec_type: 'video', width: 720, height: 1280 }] }),
    );
    expect(probe.durationMs).toBeNull();
    expect(probe.audioCodec).toBeNull();
    expect(probe.rotation).toBe(0);
  });

  it('convierte r_frame_rate de forma segura', () => {
    expect(parseFrameRate('25/1')).toBe(25);
    expect(parseFrameRate('0/0')).toBeNull();
    expect(parseFrameRate(undefined)).toBeNull();
  });
});