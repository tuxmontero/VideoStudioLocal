import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';

export interface VideoCompositionProps {
  /** Opcional para que la composición acepte las props por defecto de Remotion. */
  title?: string;
}

export const VideoComposition: React.FC<VideoCompositionProps> = ({ title = 'VerticalMonologue' }) => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 20], [0, 1], { extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill
      style={{
        background: 'linear-gradient(160deg, #09090b 0%, #18181b 55%, #27272a 100%)',
        color: '#fafafa',
        fontFamily: 'Inter, system-ui, sans-serif',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 24,
      }}
    >
      <div style={{ opacity, textAlign: 'center', padding: 80 }}>
        <div style={{ fontSize: 26, letterSpacing: 8, textTransform: 'uppercase', opacity: 0.55 }}>
          1080 × 1920
        </div>
        <div style={{ fontSize: 92, fontWeight: 600, marginTop: 24, lineHeight: 1.05 }}>{title}</div>
        <div style={{ fontSize: 28, marginTop: 32, opacity: 0.6 }}>
          Composición pendiente de F4 · subtítulos y overlays
        </div>
      </div>
    </AbsoluteFill>
  );
};