import { describe, expect, it } from 'vitest';
import { laneFromLabel, parseProbeOutput } from '../src/hardware/probe.js';

const OUTPUT = [
  'FFmpeg: ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers',
  '{"label":"h264_nvenc","status":"ok","error":""}',
  '{"label":"hevc_nvenc","status":"fail","error":"OpenEncodeSessionEx failed"}',
  '{"label":"decode_hwaccel_cuda","status":"ok","error":""}',
  '{"label":"h264_qsv@/dev/dri/renderD129","status":"fail","error":"Function not implemented"}',
  '{"label":"h264_vaapi@/dev/dri/renderD129","status":"ok","error":""}',
  '{"label":"libx264","status":"ok","error":""}',
  '{"summary":{"ok":4,"total":6,"elapsed_s":2,"ffmpeg":"/usr/bin/ffmpeg"}}',
].join('\n');

describe('parseProbeOutput', () => {
  it('extrae encoders, carril y dispositivo', () => {
    const parsed = parseProbeOutput(OUTPUT);

    expect(parsed.ffmpegVersion).toContain('ffmpeg version 6.1.1');
    expect(parsed.summary).toEqual({ ok: 4, total: 6, elapsedSeconds: 2 });
    expect(parsed.encoders).toHaveLength(5); // decode_hwaccel_cuda se descarta

    const vaapi = parsed.encoders.find((item) => item.encoder === 'h264_vaapi');
    expect(vaapi).toMatchObject({
      lane: 'vaapi',
      device: '/dev/dri/renderD129',
      status: 'ok',
      error: null,
    });

    const qsv = parsed.encoders.find((item) => item.encoder === 'h264_qsv');
    expect(qsv?.status).toBe('fail');
    expect(qsv?.error).toContain('Function not implemented');

    const cpu = parsed.encoders.find((item) => item.encoder === 'libx264');
    expect(cpu).toMatchObject({ lane: 'cpu', device: '', status: 'ok' });
  });

  it('no se rompe con líneas corruptas ni vacías', () => {
    const parsed = parseProbeOutput('\n{roto\n{"label":"raro"}\n');
    expect(parsed.encoders).toEqual([]);
    expect(parsed.summary).toEqual({ ok: 0, total: 0, elapsedSeconds: 0 });
  });

  it('clasifica etiquetas por carril', () => {
    expect(laneFromLabel('h264_nvenc')).toBe('nvenc');
    expect(laneFromLabel('hevc_qsv@/dev/dri/renderD129')).toBe('qsv');
    expect(laneFromLabel('h264_vaapi@/dev/dri/renderD129')).toBe('vaapi');
    expect(laneFromLabel('libx265')).toBe('cpu');
    expect(laneFromLabel('decode_h264_cuvid')).toBeNull();
    expect(laneFromLabel('desconocido')).toBeNull();
  });
});