import type { CSSProperties, FC, Ref } from 'react';
import type { ExportProps } from '@videostudio/shared';
import { Player, type PlayerRef } from '@remotion/player';
import { VideoComposition } from './VideoComposition.js';

export interface MonologuePlayerProps {
  inputProps: ExportProps;
  controls?: boolean;
  loop?: boolean;
  className?: string;
  style?: CSSProperties;
  playerRef?: Ref<PlayerRef>;
}

/** Preview con las mismas props y componente que el render final. */
export const MonologuePlayer: FC<MonologuePlayerProps> = ({
  inputProps,
  controls = true,
  loop = false,
  className,
  style,
  playerRef,
}) => {
  return (
    <Player
      ref={playerRef}
      component={VideoComposition}
      inputProps={inputProps}
      durationInFrames={Math.max(1, inputProps.durationInFrames)}
      fps={inputProps.fps}
      compositionWidth={inputProps.width}
      compositionHeight={inputProps.height}
      controls={controls}
      loop={loop}
      className={className}
      style={{ width: '100%', aspectRatio: '9 / 16', ...style }}
      acknowledgeRemotionLicense
    />
  );
};
