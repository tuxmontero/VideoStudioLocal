import type { CSSProperties, FC } from 'react';
import type { RenderAdvanced } from '@videostudio/shared';
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from 'remotion';

const hexToRgba = (hex: string, alpha: number): string => {
  const value = hex.replace('#', '');
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Marca de agua, barra de progreso y tarjeta de gancho (encima de overlays). */
export const BrandingLayer: FC<{ advanced: RenderAdvanced }> = ({ advanced }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const watermark = advanced.watermark;
  const bar = advanced.progressBar;
  const hook = advanced.hookCard;
  const showHook = hook && frame < hook.durationInFrames;

  let hookStyle: CSSProperties | null = null;
  if (hook && showHook) {
    const total = Math.max(1, hook.durationInFrames);
    const animFrames = Math.min(Math.max(1, Math.round((300 / 1000) * 30)), Math.max(1, Math.floor(total / 2)));
    const enter = Math.min(1, frame / animFrames);
    const exit = Math.min(1, (total - 1 - frame) / animFrames);
    const fade = clamp(Math.min(enter, exit), 0, 1);
    if (hook.animation === 'fade') hookStyle = { opacity: fade };
    else if (hook.animation === 'pop') {
      hookStyle = {
        opacity: fade,
        transform: `scale(${0.85 + 0.15 * enter})`,
        transformOrigin: 'center',
      };
    } else if (hook.animation === 'slide') {
      hookStyle = { opacity: fade, transform: `translateY(${Math.round((1 - enter) * 60)}px)` };
    } else {
      hookStyle = { opacity: 1 };
    }
  }

  const progress = durationInFrames > 1 ? clamp(frame / (durationInFrames - 1), 0, 1) : 1;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {watermark ? (
        <Img
          src={watermark.url}
          style={{
            position: 'absolute',
            width: `${watermark.widthRatio * 100}%`,
            height: 'auto',
            opacity: watermark.opacity,
            objectFit: 'contain',
            ...(watermark.corner === 'tl' || watermark.corner === 'bl'
              ? { left: watermark.marginPx }
              : { right: watermark.marginPx }),
            ...(watermark.corner === 'tl' || watermark.corner === 'tr'
              ? { top: watermark.marginPx }
              : { bottom: watermark.marginPx }),
          }}
        />
      ) : null}
      {bar ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            width: `${progress * 100}%`,
            height: bar.heightPx,
            backgroundColor: bar.color,
            ...(bar.position === 'top' ? { top: bar.marginPx } : { bottom: bar.marginPx }),
          }}
        />
      ) : null}
      {hook && showHook && hookStyle ? (
        <AbsoluteFill
          style={{
            justifyContent:
              hook.position === 'top'
                ? 'flex-start'
                : hook.position === 'bottom'
                  ? 'flex-end'
                  : 'center',
            alignItems: 'center',
            padding:
              hook.position === 'top'
                ? '260px 64px 0'
                : hook.position === 'bottom'
                  ? '0 64px 320px'
                  : '0 64px',
          }}
        >
          <div
            style={{
              ...hookStyle,
              maxWidth: 920,
              padding: '24px 40px',
              borderRadius: 28,
              backgroundColor:
                hook.backgroundColor && hook.backgroundOpacity > 0
                  ? hexToRgba(hook.backgroundColor, hook.backgroundOpacity)
                  : undefined,
              color: hook.color,
              fontSize: hook.fontSize,
              fontWeight: 800,
              lineHeight: 1.08,
              textAlign: 'center',
              textTransform: hook.uppercase ? 'uppercase' : 'none',
              fontFamily: 'Inter, sans-serif',
            }}
          >
            {hook.text}
          </div>
        </AbsoluteFill>
      ) : null}
    </AbsoluteFill>
  );
};
