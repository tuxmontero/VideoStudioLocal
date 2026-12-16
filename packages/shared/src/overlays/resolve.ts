import {
  isRangeRemoved,
  mapRangeToOutput,
  type EdlCut,
  type Timeline,
} from '../edl/timeline.js';
import type { TranscriptWord } from '../schemas/transcripts.js';
import type { OverlayRecord } from '../schemas/overlays.js';

export type OrphanReason = 'anchor_cut' | 'media_missing' | 'anchor_missing';

export interface OverlayAnchorState {
  /** Rango efectivo en source time tras re-resolver palabras si procede. */
  sourceStartMs: number;
  sourceEndMs: number;
}

export interface OverlayStateInput {
  anchorKind: 'words' | 'time';
  wordStartIdx: number | null;
  wordEndIdx: number | null;
  sourceStartMs: number;
  sourceEndMs: number;
  kind: OverlayRecord['kind'];
  mediaId: string | null;
}

export interface OverlayComputationInput {
  timeline: Pick<Timeline, 'segments' | 'sourceDurationMs'>;
  cuts: readonly EdlCut[];
  sourceDurationMs: number;
  words?: readonly TranscriptWord[];
  mediaIds?: ReadonlySet<string>;
}

export interface OverlayState {
  sourceStartMs: number;
  sourceEndMs: number;
  outputWindow: { startMs: number; endMs: number } | null;
  orphaned: boolean;
  orphanReason: OrphanReason | null;
}

/**
 * Re-resuelve un ancla de palabras: si los índices actuales existen y su rango
 * solapa con el rango guardado, se usan; si no (re-transcripción), se mantiene
 * el respaldo temporal. Devuelve null si no hay forma de resolverlo.
 */
export function resolveWordAnchor(
  words: readonly TranscriptWord[] | undefined,
  anchor: Pick<OverlayStateInput, 'wordStartIdx' | 'wordEndIdx' | 'sourceStartMs' | 'sourceEndMs'>,
): OverlayAnchorState | null {
  if (words && anchor.wordStartIdx !== null && anchor.wordEndIdx !== null) {
    const startWord = words[anchor.wordStartIdx];
    const endWord = words[anchor.wordEndIdx];
    if (startWord && endWord && endWord.endMs > startWord.startMs) {
      const candidate = { sourceStartMs: startWord.startMs, sourceEndMs: endWord.endMs };
      const overlapsStored =
        candidate.sourceStartMs < anchor.sourceEndMs && candidate.sourceEndMs > anchor.sourceStartMs;
      if (overlapsStored) return candidate;
    }
  }
  if (anchor.sourceEndMs > anchor.sourceStartMs) {
    return { sourceStartMs: anchor.sourceStartMs, sourceEndMs: anchor.sourceEndMs };
  }
  return null;
}

/**
 * Calcula la ventana de salida y el estado de huérfano de un overlay. Nunca
 * lanza: cualquier rango imposible queda huérfano con su razón.
 */
export function computeOverlayState(
  overlay: OverlayStateInput,
  context: OverlayComputationInput,
): OverlayState {
  const empty = {
    sourceStartMs: overlay.sourceStartMs,
    sourceEndMs: overlay.sourceEndMs,
    outputWindow: null,
    orphaned: true,
  };

  if (
    overlay.kind !== 'annotation' &&
    (overlay.mediaId === null ||
      (context.mediaIds !== undefined && !context.mediaIds.has(overlay.mediaId)))
  ) {
    return { ...empty, orphanReason: 'media_missing' };
  }

  let resolved: OverlayAnchorState | null;
  if (overlay.anchorKind === 'words') {
    resolved = resolveWordAnchor(context.words, overlay);
  } else {
    resolved =
      overlay.sourceEndMs > overlay.sourceStartMs
        ? { sourceStartMs: overlay.sourceStartMs, sourceEndMs: overlay.sourceEndMs }
        : null;
  }
  if (!resolved) return { ...empty, orphanReason: 'anchor_missing' };

  const duration = Math.max(0, context.sourceDurationMs);
  const sourceStartMs = Math.max(0, Math.min(resolved.sourceStartMs, duration));
  const sourceEndMs = Math.max(0, Math.min(resolved.sourceEndMs, duration));
  if (sourceEndMs <= sourceStartMs) {
    return { ...empty, orphanReason: 'anchor_missing' };
  }

  if (isRangeRemoved(context.cuts, sourceStartMs, sourceEndMs, duration)) {
    return {
      sourceStartMs,
      sourceEndMs,
      outputWindow: null,
      orphaned: true,
      orphanReason: 'anchor_cut',
    };
  }

  const outputWindow = mapRangeToOutput(
    { segments: context.timeline.segments, sourceDurationMs: duration } as Timeline,
    sourceStartMs,
    sourceEndMs,
  );
  if (!outputWindow) {
    return {
      sourceStartMs,
      sourceEndMs,
      outputWindow: null,
      orphaned: true,
      orphanReason: 'anchor_cut',
    };
  }

  return {
    sourceStartMs,
    sourceEndMs,
    outputWindow,
    orphaned: false,
    orphanReason: null,
  };
}
