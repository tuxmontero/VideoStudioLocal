import type { CSSProperties, FC } from 'react';
import { OffthreadVideo, useCurrentFrame } from 'remotion';
import type { ExportProps } from '@videostudio/shared';

interface SegmentPlayerProps {
  segment: ExportProps['segments'][number];
  muted: boolean;
  transition: ExportProps['advanced']['transition'];
}

/** Segmento conservado con opcional fundido a negro en sus bordes. */
export const SegmentPlayer: FC<SegmentPlayerProps> = ({ segment, muted, transition }) => {
  const localFrame = useCurrentFrame();
  const total = segment.durationInFrames;
  let opacity = 1;
  if (transition.type === 'fade' && transition.durationInFrames > 0 && total > 1) {
    const fade = Math.min(transition.durationInFrames, Math.floor(total / 2));
    if (fade > 0) {
      const enter = Math.min(1, localFrame / fade);
      const exit = Math.min(1, (total - 1 - localFrame) / Math.max(1, fade - 1));
      opacity = Math.max(0, Math.min(enter, exit));
    }
  }
  const style: CSSProperties = { position: 'absolute', inset: 0, opacity };
  return (
    <div style={style}>
      <OffthreadVideo
        src={segment.src}
        startFrom={segment.sourceStartFrame}
        endAt={segment.sourceStartFrame + segment.durationInFrames}
        muted={muted}
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
    </div>
  );
};
