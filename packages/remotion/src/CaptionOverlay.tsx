import type { FC } from 'react';
import type { CaptionCue, SubtitleStyle } from '@videostudio/shared';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';

const hexToRgba = (hex: string, alpha: number): string => {
  const value = hex.replace('#', '');
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

export interface CaptionOverlayProps {
  captions: readonly CaptionCue[];
  style: SubtitleStyle;
}

/** Capa de subtítulos: resalta/anima la palabra activa en tiempo de salida. */
export const CaptionOverlay: FC<CaptionOverlayProps> = ({ captions, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const timeMs = (frame / fps) * 1000;
  const cue = captions.find((item) => timeMs >= item.startMs && timeMs <= item.endMs);
  if (!cue) return null;

  const hasBox = style.backgroundColor !== null && style.backgroundOpacity > 0;
  const justify =
    style.position === 'top' ? 'flex-start' : style.position === 'center' ? 'center' : 'flex-end';
  const activeMargin =
    style.position === 'bottom'
      ? { paddingBottom: style.marginV }
      : style.position === 'top'
        ? { paddingTop: style.marginV }
        : {};

  return (
    <AbsoluteFill
      style={{
        justifyContent: justify,
        alignItems: 'center',
        paddingLeft: 64,
        paddingRight: 64,
        pointerEvents: 'none',
        ...activeMargin,
      }}
    >
      <div
        style={{
          maxWidth: 952,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          alignItems: 'baseline',
          columnGap: '0.28em',
          rowGap: '0.1em',
          padding: hasBox ? '20px 36px' : 0,
          borderRadius: hasBox ? 24 : 0,
          backgroundColor: hasBox
            ? hexToRgba(style.backgroundColor as string, style.backgroundOpacity)
            : undefined,
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: 1.08,
          textAlign: 'center',
          textTransform: style.uppercase ? 'uppercase' : 'none',
          letterSpacing: '-0.01em',
        }}
      >
        {cue.words.map((word, index) => {
          const active = timeMs >= word.startMs && timeMs <= word.endMs;
          const duration = Math.max(1, word.endMs - word.startMs);
          const progress = Math.max(0, Math.min(1, (timeMs - word.startMs) / duration));
          const animation = style.animation;
          const color =
            animation === 'phrase' ||
            ((animation === 'word' || animation === 'pop' || animation === 'bounce') && active)
              ? style.highlightColor
              : style.color;

          const styleObj: React.CSSProperties = {
            WebkitTextStrokeWidth: style.outlineWidth > 0 ? style.outlineWidth : 0,
            WebkitTextStrokeColor: style.outlineColor,
            paintOrder: 'stroke fill',
          };

          if (animation === 'karaoke' && active) {
            const pct = Math.round(progress * 100);
            styleObj.color = 'transparent';
            styleObj.backgroundImage = `linear-gradient(90deg, ${style.highlightColor} ${pct}%, ${style.color} ${pct}%)`;
            styleObj.WebkitBackgroundClip = 'text';
            styleObj.backgroundClip = 'text';
          } else {
            styleObj.color = color;
          }
          if (animation === 'pop' && active) {
            const scale = 1 + 0.12 * Math.sin(Math.PI * progress);
            styleObj.transform = `scale(${scale.toFixed(3)})`;
            styleObj.display = 'inline-block';
          } else if (animation === 'bounce' && active) {
            const offset = -0.12 * Math.sin(Math.PI * progress);
            styleObj.transform = `translateY(${offset.toFixed(3)}em)`;
            styleObj.display = 'inline-block';
          }
          return (
            <span key={`${index}-${word.startMs}`} style={styleObj}>
              {word.text}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
