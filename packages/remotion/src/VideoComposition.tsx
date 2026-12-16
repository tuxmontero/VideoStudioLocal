import type { CSSProperties, FC } from 'react';
import type { ExportProps } from '@videostudio/shared';
import { AbsoluteFill, Sequence, useCurrentFrame } from 'remotion';
import { BrandingLayer } from './BrandingLayer.js';
import { CaptionOverlay } from './CaptionOverlay.js';
import { activeSplitLayout, OverlayLayer } from './OverlayLayer.js';
import { SegmentPlayer } from './SegmentPlayer.js';

export type VideoCompositionProps = ExportProps;

/** Composición vertical 1080x1920: EDL + overlays + branding + subtítulos. */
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
            <SegmentPlayer
              segment={segment}
              muted={props.muted}
              transition={props.advanced.transition}
            />
          </Sequence>
        ))}
      </div>
      <OverlayLayer overlays={props.overlays} />
      <BrandingLayer advanced={props.advanced} />
      {props.subtitlesEnabled ? (
        <CaptionOverlay captions={props.captions} style={props.style} />
      ) : null}
    </AbsoluteFill>
  );
};
