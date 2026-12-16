import type { Timeline } from '../edl/timeline.js';
import type { TranscriptWord } from '../schemas/transcripts.js';
import type { SubtitleStyle } from '../schemas/subtitles.js';
import type {
  AnnotationConfig,
  MediaOverlayConfig,
  OverlayKind,
} from '../schemas/overlays.js';
import {
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  type AdvancedOutputSettings,
} from '../schemas/advanced-output.js';
import { buildCaptionCues, type CaptionCue } from '../subtitles/captions.js';

export const EXPORT_FPS = 30;
export const EXPORT_WIDTH = 1080;
export const EXPORT_HEIGHT = 1920;

/** Ruta relativa de un medio de biblioteca a URL pública de solo lectura. */
export function mediaPathToUrl(path: string): string {
  return `/library/${path.replace(/^media\/library\//, '')}`;
}

/** Overlay ya resuelto contra la EDL (ventana en tiempo de salida). */
export interface OverlayForExport {
  id: string;
  kind: OverlayKind;
  /** Ruta relativa `media/library/...` o null en anotaciones. */
  mediaPath: string | null;
  outputWindow: { startMs: number; endMs: number } | null;
  orphaned: boolean;
  config: MediaOverlayConfig | AnnotationConfig;
  mediaDurationMs?: number | null;
}

export type RenderWatermark = {
  url: string;
  corner: 'tl' | 'tr' | 'bl' | 'br';
  widthRatio: number;
  opacity: number;
  marginPx: number;
};

export type RenderProgressBar = {
  color: string;
  heightPx: number;
  position: 'top' | 'bottom';
  marginPx: number;
};

export type RenderHookCard = {
  text: string;
  durationInFrames: number;
  position: 'top' | 'center' | 'bottom';
  fontSize: number;
  color: string;
  backgroundColor: string | null;
  backgroundOpacity: number;
  animation: 'none' | 'fade' | 'pop' | 'slide';
  uppercase: boolean;
};

export type RenderAdvanced = {
  transition: { type: 'none' | 'fade'; durationInFrames: number };
  watermark: RenderWatermark | null;
  progressBar: RenderProgressBar | null;
  hookCard: RenderHookCard | null;
};

/** Overlay con la info ya convertida a frames para Remotion. */
export type RenderOverlay = {
  id: string;
  kind: OverlayKind;
  mediaUrl: string | null;
  startMs: number;
  endMs: number;
  fromFrame: number;
  durationInFrames: number;
  /** Duración del clip en frames si es un vídeo; para Loop. */
  loopDurationInFrames: number | null;
  config: MediaOverlayConfig | AnnotationConfig;
};

export interface ExportSegmentProps {
  /** URL o ruta que entiende OffthreadVideo; la misma para todos los tramos. */
  src: string;
  /** Frame de origen donde empieza el tramo (source time * fps). */
  sourceStartFrame: number;
  /** Duración del tramo en frames. */
  durationInFrames: number;
  /** Frame de la línea de tiempo de salida donde se coloca. */
  fromFrame: number;
}

export type ExportProps = {
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  segments: ExportSegmentProps[];
  subtitlesEnabled: boolean;
  captions: CaptionCue[];
  style: SubtitleStyle;
  background: string;
  /** true en el render final (el audio va en pista separada). */
  muted: boolean;
  overlays: RenderOverlay[];
  advanced: RenderAdvanced;
};

export interface BuildExportPropsInput {
  timeline: Pick<Timeline, 'segments'>;
  /** URL/ruta del vídeo de origen (proxy en preview, original en render). */
  videoUrl: string;
  words?: readonly TranscriptWord[];
  subtitlesEnabled: boolean;
  style: SubtitleStyle;
  background?: string;
  muted?: boolean;
  overlays?: readonly OverlayForExport[];
  /** Base para URLs de medios en render (p. ej. http://127.0.0.1:3000). */
  mediaBaseUrl?: string;
  advanced?: AdvancedOutputSettings;
  /** Ruta relativa del medio de la marca de agua (media/library/...). */
  watermarkMediaPath?: string | null;
}

const msToFrame = (ms: number, fps: number): number => Math.round((ms * fps) / 1000);

/**
 * Props deterministas para Remotion. Las usan la preview (@remotion/player)
 * y el render final: no puede haber estilos ni duraciones duplicadas.
 */
export function buildExportProps(input: BuildExportPropsInput): ExportProps {
  const fps = EXPORT_FPS;
  const segments: ExportSegmentProps[] = [];
  let cursor = 0;
  for (const segment of input.timeline.segments) {
    const durationMs = Math.max(0, segment.sourceOutMs - segment.sourceInMs);
    const durationInFrames = Math.round((durationMs * fps) / 1000);
    if (durationInFrames <= 0) continue;
    segments.push({
      src: input.videoUrl,
      sourceStartFrame: msToFrame(segment.sourceInMs, fps),
      durationInFrames,
      fromFrame: cursor,
    });
    cursor += durationInFrames;
  }

  const captions = input.subtitlesEnabled
    ? buildCaptionCues(input.words ?? [], input.timeline, input.style)
    : [];

  const overlays: RenderOverlay[] = [];
  for (const overlay of input.overlays ?? []) {
    if (overlay.orphaned || !overlay.outputWindow) continue;
    const { startMs, endMs } = overlay.outputWindow;
    if (endMs <= startMs) continue;
    const fromFrame = msToFrame(startMs, fps);
    const endFrame = Math.max(fromFrame + 1, msToFrame(endMs, fps));
    const mediaUrl =
      overlay.kind === 'annotation' || !overlay.mediaPath
        ? null
        : `${input.mediaBaseUrl ?? ''}${mediaPathToUrl(overlay.mediaPath)}`;
    const loopFrames =
      overlay.kind === 'video' && overlay.mediaDurationMs && overlay.mediaDurationMs > 0
        ? Math.max(1, msToFrame(overlay.mediaDurationMs, fps))
        : null;
    overlays.push({
      id: overlay.id,
      kind: overlay.kind,
      mediaUrl,
      startMs,
      endMs,
      fromFrame,
      durationInFrames: endFrame - fromFrame,
      loopDurationInFrames: loopFrames,
      config: overlay.config,
    });
  }
  overlays.sort(
    (a, b) =>
      a.config.zIndex - b.config.zIndex ||
      a.fromFrame - b.fromFrame ||
      a.id.localeCompare(b.id),
  );

  const advancedInput = input.advanced ?? DEFAULT_ADVANCED_OUTPUT_SETTINGS;
  const transitionFrames =
    advancedInput.transition.type === 'fade'
      ? Math.max(0, Math.round((advancedInput.transition.durationMs * fps) / 1000))
      : 0;
  const watermark =
    advancedInput.watermark && input.watermarkMediaPath
      ? {
          url: `${input.mediaBaseUrl ?? ''}${mediaPathToUrl(input.watermarkMediaPath)}`,
          corner: advancedInput.watermark.corner,
          widthRatio: advancedInput.watermark.widthRatio,
          opacity: advancedInput.watermark.opacity,
          marginPx: advancedInput.watermark.marginPx,
        }
      : null;
  const progressBar = advancedInput.progressBar
    ? { ...advancedInput.progressBar }
    : null;
  const hookCard =
    advancedInput.hookCard && advancedInput.hookCard.text.trim() && cursor > 0
      ? {
          text: advancedInput.hookCard.text.trim(),
          durationInFrames: Math.max(
            1,
            Math.min(
              cursor,
              Math.round((advancedInput.hookCard.durationMs * fps) / 1000),
            ),
          ),
          position: advancedInput.hookCard.position,
          fontSize: advancedInput.hookCard.fontSize,
          color: advancedInput.hookCard.color,
          backgroundColor: advancedInput.hookCard.backgroundColor,
          backgroundOpacity: advancedInput.hookCard.backgroundOpacity,
          animation: advancedInput.hookCard.animation,
          uppercase: advancedInput.hookCard.uppercase,
        }
      : null;
  const advanced: RenderAdvanced = {
    transition: { type: advancedInput.transition.type, durationInFrames: transitionFrames },
    watermark,
    progressBar,
    hookCard,
  };

  return {
    fps,
    width: EXPORT_WIDTH,
    height: EXPORT_HEIGHT,
    durationInFrames: cursor,
    segments,
    subtitlesEnabled: input.subtitlesEnabled,
    captions,
    style: input.style,
    background: input.background ?? '#000000',
    muted: input.muted ?? false,
    overlays,
    advanced,
  };
}
