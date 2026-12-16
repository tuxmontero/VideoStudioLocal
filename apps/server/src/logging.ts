import pino, { type Logger } from 'pino';

/**
 * Logger estructurado. Redacta cualquier campo que pueda contener secretos:
 * las claves de los proveedores de IA nunca deben aparecer en un log.
 */
export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        '*.apiKey',
        '*.api_key',
        '*.api_key_ciphertext',
        'apiKey',
        'api_key',
      ],
      censor: '[redactado]',
    },
    base: { service: 'videostudio' },
  });
}