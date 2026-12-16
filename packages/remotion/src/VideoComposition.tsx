import type { CSSProperties, FC } from 'react';
import type { ExportProps } from '@videostudio/shared';
import { AbsoluteFill, OffthreadVideo, Sequence, useCurrentFrame } from 'remotion';
import { CaptionOverlay } from './CaptionOverlay.js';
import { activeSplitLayout, OverlayLayer } from './OverlayLayer.js';

export type VideoCompositionProps = ExportProps;

/** Composición vertical 1080x1920: EDL + overlays/anotaciones + subtítulos. */
export const VideoComposition: FC<VideoCompositionProps> = (props) => {
  const frame = useCurrentFrame();
  const split = activeSplitLayout(props.overlays, frame);
  const baseStyle: CSSProperties = split
    ? {
        position: 'absolute',
        left: 0,
        width: '100%',
        height: '50%',
        top: split === 'split_top' ? '50%' : 0,
        overflow: 'hidden',
      }
    : { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'hidden' };

  return (
    <AbsoluteFill style={{ backgroundColor: props.background }}>
      <div style={baseStyle}>
        {props.segments.map((segment, index) => (
          <Sequence
            key={`${index}-${segment.fromFrame}`}
            from={segment.fromFrame}
            durationInFrames={segment.durationInFrames}
          >
            <OffthreadVideo
              src={segment.src}
              startFrom={segment.sourceStartFrame}
              endAt={segment.sourceStartFrame + segment.durationInFrames}
              muted={props.muted}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </Sequence>
        ))}
      </div>
      <OverlayLayer overlays={props.overlays} />
      {props.subtitlesEnabled ? (
        <CaptionOverlay captions={props.captions} style={props.style} />
      ) : null}
    </AbsoluteFill>
  );
};
