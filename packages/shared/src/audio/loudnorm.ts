import { z } from 'zod';

export interface LoudnormMeasurement {
  inputI: number;
  inputTp: number;
  inputLra: number;
  inputThresh: number;
  targetOffset: number;
}

const numberString = z.coerce.number().finite();

const LoudnormJsonSchema = z.object({
  input_i: numberString,
  input_tp: numberString,
  input_lra: numberString,
  input_thresh: numberString,
  target_offset: numberString.default(0),
});

/**
 * Extrae el bloque JSON que loudnorm=print_format=json escribe en stderr.
 * Devuelve null si no hay bloque o si el audio es silencio (-inf), en cuyo
 * caso no tiene sentido normalizar.
 */
export function parseLoudnormJson(stderr: string): LoudnormMeasurement | null {
  const lastBrace = stderr.lastIndexOf('}');
  if (lastBrace < 0) return null;
  const firstBrace = stderr.lastIndexOf('{', lastBrace);
  if (firstBrace < 0) return null;

  const candidate = stderr.slice(firstBrace, lastBrace + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || !('input_i' in parsed)) return null;

  const checked = LoudnormJsonSchema.safeParse(parsed);
  if (!checked.success) return null;
  const data = checked.data;
  return {
    inputI: data.input_i,
    inputTp: data.input_tp,
    inputLra: data.input_lra,
    inputThresh: data.input_thresh,
    targetOffset: data.target_offset,
  };
}
