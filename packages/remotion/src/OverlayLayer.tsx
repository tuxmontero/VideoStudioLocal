import type { CSSProperties, FC } from 'react';
import type {
  AnnotationConfig,
  MediaOverlayConfig,
  OverlayRect,
  RenderOverlay,
} from '@videostudio/shared';
import { AbsoluteFill, Img, Loop, OffthreadVideo, useCurrentFrame, useVideoConfig } from 'remotion';
import { AnnotationShape } from './AnnotationLayer.js';

const PIP_RECTS: Record<string, { x: number; y: number }> = {
  tl: { x: 0.06, y: 0.06 },
  tr: { x: 0.58, y: 0.06 },
  bl: { x: 0.06, y: 0.64 },
  br: { x: 0.58, y: 0.64 },
};

const resolveRect = (config: MediaOverlayConfig): OverlayRect => {
  switch (config.layout) {
    case 'fullscreen':
      return { x: 0, y: 0, width: 1, height: 1 };
    case 'split_top':
      return { x: 0, y: 0, width: 1, height: 0.5 };
    case 'split_bottom':
      return { x: 0, y: 0.5, width: 1, height: 0.5 };
    case 'free':
      return config.rect ?? { x: 0.1, y: 0.1, width: 0.8, height: 0.6 };
    case 'pip': {
      if (config.rect) return config.rect;
      const position = PIP_RECTS[config.corner ?? 'tr'] ?? PIP_RECTS.tr!;
      return { x: position.x, y: position.y, width: 0.36, height: 0.3 };
    }
  }
};

const isActive = (overlay: RenderOverlay, frame: number): boolean =>
  frame >= overlay.fromFrame && frame < overlay.fromFrame + overlay.durationInFrames;

/**
 * Devuelve el layout split activo (si hay uno) para reencuadrar el vídeo base.
 * El overlay de mayor zIndex gana si hay varios splits a la vez.
 */
export function activeSplitLayout(
  overlays: readonly RenderOverlay[],
  frame: number,
): 'split_top' | 'split_bottom' | null {
  let found: { zIndex: number; layout: 'split_top' | 'split_bottom' } | null = null;
  for (const overlay of overlays) {
    if (overlay.kind === 'annotation' || !isActive(overlay, frame)) continue;
    const config = overlay.config as MediaOverlayConfig;
    if (config.layout !== 'split_top' && config.layout !== 'split_bottom') continue;
    if (!found || config.zIndex >= found.zIndex) {
      found = { zIndex: config.zIndex, layout: config.layout };
    }
  }
  return found?.layout ?? null;
}

const animationStyle = (overlay: RenderOverlay, localFrame: number): CSSProperties => {
  const config = overlay.config;
  const baseOpacity = overlay.kind === 'annotation' ? 1 : (config as MediaOverlayConfig).opacity;
  const fps = 30;
  const total = overlay.durationInFrames;
  const animFrames = Math.min(
    Math.round(((config.animationMs ?? 0) / 1000) * fps),
    Math.max(0, Math.floor(total / 2)),
  );
  if (config.animation === 'none' || animFrames <= 0) return { opacity: baseOpacity };

  const enter = Math.min(1, Math.max(0, localFrame / animFrames));
  const exit = Math.min(1, Math.max(0, (total - 1 - localFrame) / animFrames));
  const fade = Math.min(enter, exit);
  if (config.animation === 'fade') return { opacity: baseOpacity * fade };
  if (config.animation === 'slide_up') {
    return {
      opacity: baseOpacity * fade,
      transform: `translateY(${Math.round((1 - enter) * 80)}px)`,
    };
  }
  if (config.animation === 'pop') {
    return {
      opacity: baseOpacity * fade,
      transform: `scale(${0.85 + 0.15 * enter})`,
      transformOrigin: 'center',
    };
  }
  return { opacity: baseOpacity };
};

/** Capa de overlays de media y anotaciones (siempre debajo de los subtítulos). */
export const OverlayLayer: FC<{ overlays: readonly RenderOverlay[] }> = ({ overlays }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  void fps;

  const media = overlays
    .filter((overlay) => overlay.kind !== 'annotation' && isActive(overlay, frame))
    .sort((a, b) => a.config.zIndex - b.config.zIndex || a.id.localeCompare(b.id));
  const annotations = overlays
    .filter((overlay) => overlay.kind === 'annotation' && isActive(overlay, frame))
    .sort((a, b) => a.config.zIndex - b.config.zIndex || a.id.localeCompare(b.id));

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {media.map((overlay) => {
        if (!overlay.mediaUrl) return null;
        const config = overlay.config as MediaOverlayConfig;
        const rect = resolveRect(config);
        const localFrame = frame - overlay.fromFrame;
        const style: CSSProperties = {
          position: 'absolute',
          left: `${rect.x * 100}%`,
          top: `${rect.y * 100}%`,
          width: `${rect.width * 100}%`,
          height: `${rect.height * 100}%`,
          overflow: 'hidden',
          ...animationStyle(overlay, localFrame),
        };
        const mediaStyle: CSSProperties = { width: '100%', height: '100%', objectFit: 'cover' };
        return (
          <div key={overlay.id} style={style}>
            {overlay.kind === 'image' ? (
              <Img src={overlay.mediaUrl} style={mediaStyle} />
            ) : config.loop && overlay.loopDurationInFrames ? (
              <Loop durationInFrames={overlay.loopDurationInFrames}>
                <OffthreadVideo src={overlay.mediaUrl} muted style={mediaStyle} />
              </Loop>
            ) : (
              <OffthreadVideo src={overlay.mediaUrl} muted style={mediaStyle} />
            )}
          </div>
        );
      })}
      {annotations.map((overlay) => {
        const localFrame = frame - overlay.fromFrame;
        return (
          <AbsoluteFill
            key={overlay.id}
            style={{ ...animationStyle(overlay, localFrame), pointerEvents: 'none' }}
          >
            <AnnotationShape id={overlay.id} config={overlay.config as AnnotationConfig} />
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};
