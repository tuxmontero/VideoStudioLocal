import { describe, expect, it } from 'vitest';
import type { EncoderLane, HardwareEncoder, LaneConfig } from '@videostudio/shared';
import {
  buildVideoArgs,
  encoderName,
  planEncoder,
  type PlanRequest,
} from '../src/services/encoder-plan.js';

const lanes = (overrides: Partial<Record<EncoderLane, Partial<LaneConfig>>> = {}): LaneConfig[] => {
  const base: LaneConfig[] = [
    { lane: 'nvenc', concurrency: 2, enabled: true },
    { lane: 'qsv', concurrency: 1, enabled: true },
    { lane: 'vaapi', concurrency: 1, enabled: true },
    { lane: 'cpu', concurrency: 1, enabled: true },
  ];
  return base.map((lane) => ({ ...lane, ...(overrides[lane.lane] ?? {}) }));
};

const idle: Record<EncoderLane, number> = { nvenc: 0, qsv: 0, vaapi: 0, cpu: 0 };

const cap = (encoder: string, lane: EncoderLane, status: 'ok' | 'fail' = 'ok', device = ''): HardwareEncoder => ({
  encoder,
  lane,
  device,
  status,
  error: status === 'fail' ? 'fallo simulado' : null,
});

const proxy: PlanRequest = { kind: 'proxy', height: 1280, quality: 26, filter: 'scale=-2:1280' };

describe('planEncoder', () => {
  it('sin sondeo, pide probar hardware', () => {
    const outcome = planEncoder(proxy, null, lanes(), idle);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('no-probe');
  });

  it('con QSV roto elige VAAPI en el nodo correcto', () => {
    const capabilities = [
      cap('h264_qsv', 'qsv', 'fail', '/dev/dri/renderD129'),
      cap('h264_vaapi', 'vaapi', 'ok', '/dev/dri/renderD129'),
      cap('libx264', 'cpu', 'ok'),
    ];
    const outcome = planEncoder(proxy, capabilities, lanes(), idle);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.decision.lane).toBe('vaapi');
    expect(outcome.decision.device).toBe('/dev/dri/renderD129');
    // Regresión: el nodo del sondeo debe acabar en -vaapi_device.
    expect(outcome.decision.globalArgs).toEqual(['-vaapi_device', '/dev/dri/renderD129']);
    expect(outcome.decision.reason).toContain('qsv');
    expect(outcome.decision.reason).toContain('sin h264_qsv operativo');
  });

  it('los exports prefieren NVENC', () => {
    const capabilities = [
      cap('h264_nvenc', 'nvenc'),
      cap('h264_vaapi', 'vaapi', 'ok', '/dev/dri/renderD129'),
      cap('libx264', 'cpu'),
    ];
    const outcome = planEncoder({ kind: 'export' }, capabilities, lanes(), idle);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.decision.lane).toBe('nvenc');
  });

  it('respeta forceCpu', () => {
    const capabilities = [cap('h264_nvenc', 'nvenc'), cap('libx264', 'cpu')];
    const outcome = planEncoder({ ...proxy, forceCpu: true }, capabilities, lanes(), idle);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.decision.lane).toBe('cpu');
      expect(outcome.decision.videoArgs).toContain('libx264');
    }
  });

  it('salta carriles deshabilitados o sin encoder válido', () => {
    const capabilities = [
      cap('h264_qsv', 'qsv'),
      cap('h264_vaapi', 'vaapi', 'ok', '/dev/dri/renderD129'),
    ];
    const outcome = planEncoder(proxy, capabilities, lanes({ qsv: { enabled: false } }), idle);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.decision.lane).toBe('vaapi');
  });

  it('espera (lanes-busy) si el único carril viable está lleno', () => {
    const capabilities = [cap('h264_vaapi', 'vaapi', 'ok', '/dev/dri/renderD129')];
    const outcome = planEncoder(proxy, capabilities, lanes(), { ...idle, vaapi: 1 });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('lanes-busy');
  });

  it('falla si el último sondeo no deja ningún carril', () => {
    const capabilities = [cap('h264_qsv', 'qsv', 'fail')];
    const outcome = planEncoder(proxy, capabilities, lanes(), idle);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('no-capability');
  });

  it('respeta la concurrencia de NVENC (2 sesiones)', () => {
    const capabilities = [cap('h264_nvenc', 'nvenc')];
    const two = { ...idle, nvenc: 2 };
    const outcome = planEncoder({ kind: 'export' }, capabilities, lanes(), two);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('lanes-busy');
  });
});

describe('buildVideoArgs', () => {
  it('VAAPI escala antes de subir a la GPU', () => {
    const { globalArgs, videoArgs } = buildVideoArgs('vaapi', 'h264', {
      filter: 'scale=-2:1280',
      device: '/dev/dri/renderD129',
    });
    expect(globalArgs).toEqual(['-vaapi_device', '/dev/dri/renderD129']);
    expect(videoArgs).toContain('scale=-2:1280,format=nv12,hwupload');
    expect(videoArgs).toContain('h264_vaapi');
    expect(videoArgs).toContain('-global_quality');
  });

  it('QSV usa extra_hw_frames y su propio dispositivo', () => {
    const { globalArgs, videoArgs } = buildVideoArgs('qsv', 'hevc', {
      filter: 'scale=-2:1280',
      device: '/dev/dri/renderD129',
    });
    expect(globalArgs).toEqual([
      '-init_hw_device',
      'qsv=hw:/dev/dri/renderD129',
      '-filter_hw_device',
      'hw',
    ]);
    expect(videoArgs).toContain('scale=-2:1280,format=nv12,hwupload=extra_hw_frames=64');
    expect(videoArgs).toContain('hevc_qsv');
  });

  it('respeta el orden de nombres por códec', () => {
    expect(encoderName('h264', 'nvenc')).toBe('h264_nvenc');
    expect(encoderName('hevc', 'vaapi')).toBe('hevc_vaapi');
    expect(encoderName('hevc', 'cpu')).toBe('libx265');
  });
});