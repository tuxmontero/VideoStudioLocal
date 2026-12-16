export const RECORDING_CHUNK_BYTES_MAX = 64 * 1024 * 1024;

export interface MarkerInput {
  kind: 'retake' | 'note' | 'highlight';
  timeMs: number;
  endMs?: number | null;
  note?: string | null;
}

export interface NormalizedMarker {
  kind: 'retake' | 'note' | 'highlight';
  timeMs: number;
  endMs: number | null;
  note: string | null;
}

/**
 * Ajusta los marcadores de una grabación a la duración real medida por
 * ffprobe: rechaza tiempos negativos o rangos invertidos y acota los que se
 * pasan unos milisegundos del final. Un rango que colapsa queda puntual.
 */
export function clampMarkersToDuration(
  markers: readonly MarkerInput[],
  durationMs: number,
): NormalizedMarker[] {
  const duration = Math.max(0, Math.round(durationMs));
  return markers.map((marker, index) => {
    if (!Number.isFinite(marker.timeMs) || marker.timeMs < 0) {
      throw new Error(`Marcador ${index + 1}: tiempo negativo o inválido.`);
    }
    if (marker.endMs !== null && marker.endMs !== undefined) {
      if (!Number.isFinite(marker.endMs) || marker.endMs <= marker.timeMs) {
        throw new Error(`Marcador ${index + 1}: el rango está invertido o vacío.`);
      }
    }
    const start = Math.max(0, Math.min(Math.round(marker.timeMs), duration));
    let end =
      marker.endMs === null || marker.endMs === undefined
        ? null
        : Math.max(0, Math.min(Math.round(marker.endMs), duration));
    if (end !== null && end <= start) end = null;
    return {
      kind: marker.kind,
      timeMs: start,
      endMs: end,
      note: marker.note?.trim() ? marker.note.trim() : null,
    };
  });
}
