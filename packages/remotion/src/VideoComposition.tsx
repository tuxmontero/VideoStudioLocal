import type { FC } from 'react';
import type { ExportProps } from '@videostudio/shared';
import { AbsoluteFill, OffthreadVideo, Sequence } from 'remotion';
import { CaptionOverlay } from './CaptionOverlay.js';

export type VideoCompositionProps = ExportProps;

/** Composición vertical 1080x1920: segmentos de la EDL + subtítulos. */
export const VideoComposition: FC<VideoCompositionProps> = (props) => {
  return (
    <AbsoluteFill style={{ backgroundColor: props.background }}>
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
      {props.subtitlesEnabled ? (
        <CaptionOverlay captions={props.captions} style={props.style} />
      ) : null}
    </AbsoluteFill>
  );
};
