import type { Timeline } from '../edl/timeline.js';
import type { TranscriptWord } from '../schemas/transcripts.js';
import type { SubtitleStyle } from '../schemas/subtitles.js';
import { buildCaptionCues, type CaptionCue } from '../subtitles/captions.js';

export const EXPORT_FPS = 30;
export const EXPORT_WIDTH = 1080;
export const EXPORT_HEIGHT = 1920;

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
  };
}
