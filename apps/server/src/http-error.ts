/** Error con código HTTP y datos extra para el cliente. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function errorPayload(error: unknown): { statusCode: number; body: Record<string, unknown> } {
  if (error instanceof HttpError) {
    return {
      statusCode: error.statusCode,
      body: { error: error.message, ...(error.details ?? {}) },
    };
  }
  return { statusCode: 500, body: { error: 'Error interno del servidor.' } };
}