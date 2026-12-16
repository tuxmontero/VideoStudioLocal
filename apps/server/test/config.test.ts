import { describe, expect, it } from 'vitest';
import { loadConfig, testConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('aplica valores por defecto', () => {
    const config = loadConfig({});
    expect(config.PORT).toBe(3000);
    expect(config.HOST).toBe('127.0.0.1');
    expect(config.DATA_DIR).toBe('/data');
  });

  it('trata cadenas vacías como ausentes', () => {
    const config = loadConfig({ DATA_DIR: '', PORT: '' });
    expect(config.DATA_DIR).toBe('/data');
    expect(config.PORT).toBe(3000);
  });

  it('convierte el puerto a número y rechaza valores imposibles', () => {
    expect(loadConfig({ PORT: '4321' }).PORT).toBe(4321);
    expect(() => loadConfig({ PORT: '99999' })).toThrow(/Configuración inválida/);
  });

  it('rechaza una URL de whisper inválida', () => {
    expect(() => loadConfig({ WHISPER_URL: 'whisper:8000' })).toThrow(/WHISPER_URL/);
  });

  it('testConfig no depende del entorno real', () => {
    const config = testConfig({ PORT: 4000 });
    expect(config.NODE_ENV).toBe('test');
    expect(config.PORT).toBe(4000);
  });
});