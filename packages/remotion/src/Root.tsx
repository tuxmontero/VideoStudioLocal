import type { FC } from 'react';
import { DEFAULT_SUBTITLE_STYLE, type ExportProps } from '@videostudio/shared';
import { Composition } from 'remotion';
import { VideoComposition } from './VideoComposition.js';

const defaultProps: ExportProps = {
  fps: 30,
  width: 1080,
  height: 1920,
  durationInFrames: 300,
  segments: [],
  subtitlesEnabled: false,
  captions: [],
  style: DEFAULT_SUBTITLE_STYLE,
  background: '#000000',
  muted: false,
  overlays: [],
  advanced: {
    transition: { type: 'none', durationInFrames: 0 },
    watermark: null,
    progressBar: null,
    hookCard: null,
  },
};

export const RemotionRoot: FC = () => {
  return (
    <Composition
      id="VerticalMonologue"
      component={VideoComposition}
      durationInFrames={defaultProps.durationInFrames}
      fps={defaultProps.fps}
      width={defaultProps.width}
      height={defaultProps.height}
      defaultProps={defaultProps}
      calculateMetadata={({ props }) => ({
        durationInFrames: Math.max(1, props.durationInFrames),
        fps: props.fps,
        width: props.width,
        height: props.height,
      })}
    />
  );
};
