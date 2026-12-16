import { Composition } from 'remotion';
import { VideoComposition } from './VideoComposition';

/**
 * Composición 9:16 del proyecto. En F0 es un marcador de posición: la
 * composición real (vídeo según EDL, subtítulos y overlays) llega en F4.
 * El tamaño y fps son ya los definitivos para no rehacer el encuadre.
 */
export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="VerticalMonologue"
      component={VideoComposition}
      durationInFrames={300}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={{ title: 'VerticalMonologue' }}
    />
  );
};