import type { LoudnormMeasurement } from '@videostudio/shared';

export interface AudioSegment {
  sourceInMs: number;
  sourceOutMs: number;
}

export interface MusicOptions {
  volumeDb: number;
  ducking: boolean;
  loop: boolean;
}

export interface AudioGraphOptions {
  segments: readonly AudioSegment[];
  outputDurationMs: number;
  hasOriginalAudio: boolean;
  denoise: boolean;
  eqCompressor: boolean;
  music: MusicOptions | null;
  normalize: boolean;
  measurement?: LoudnormMeasurement | null;
  printJson?: boolean;
  /** Transición visual fade: aplica afade in/out a cada tramo de voz. */
  transition?: { type: 'none' | 'fade'; durationMs: number };
}

export interface AudioGraph {
  filterComplex: string;
  outputLabel: string;
  hasAudio: boolean;
}

export const DEFAULT_LOUDNORM = { targetI: -14, targetTp: -1.5, targetLra: 11 } as const;

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

export function buildLoudnormFilter(
  measurement: LoudnormMeasurement | null,
  printJson: boolean,
): string {
  const base = `loudnorm=I=${DEFAULT_LOUDNORM.targetI}:TP=${DEFAULT_LOUDNORM.targetTp}:LRA=${DEFAULT_LOUDNORM.targetLra}`;
  const measured = measurement
    ? `:measured_I=${measurement.inputI}:measured_LRA=${measurement.inputLra}:measured_TP=${measurement.inputTp}:measured_thresh=${measurement.inputThresh}:offset=${measurement.targetOffset}:linear=true`
    : '';
  return `${base}${measured}${printJson ? ':print_format=json' : ''}`;
}

/**
 * Construye el filter_complex de audio: corta la voz según la EDL, aplica la
 * cadena de voz, mezcla música (con ducking opcional) y normaliza loudness.
 * Todo es determinista para poder probarlo sin FFmpeg.
 */
export function buildAudioGraph(options: AudioGraphOptions): AudioGraph {
  const parts: string[] = [];
  const hasVoice = options.hasOriginalAudio && options.segments.length > 0;
  const musicIndex = options.hasOriginalAudio ? 1 : 0;

  if (hasVoice) {
    const labels: string[] = [];
    options.segments.forEach((segment, index) => {
      let chain = `[0:a]atrim=start=${seconds(segment.sourceInMs)}:end=${seconds(segment.sourceOutMs)},asetpts=PTS-STARTPTS`;
      if (options.transition?.type === 'fade') {
        const segDuration = Math.max(0, (segment.sourceOutMs - segment.sourceInMs) / 1000);
        const fade = Math.min(options.transition.durationMs / 1000, segDuration / 2);
        if (fade >= 0.01) {
          chain += `,afade=t=in:st=0:d=${fade.toFixed(3)},afade=t=out:st=${(segDuration - fade).toFixed(3)}:d=${fade.toFixed(3)}`;
        }
      }
      parts.push(`${chain}[a${index}]`);
      labels.push(`[a${index}]`);
    });
    const chain = ['aformat=sample_rates=48000:channel_layouts=stereo'];
    if (options.denoise) chain.push('afftdn=nf=-25');
    if (options.eqCompressor) {
      chain.push(
        'highpass=f=80',
        'equalizer=f=3000:t=q:w=1:g=2',
        'acompressor=threshold=-18dB:ratio=3:attack=5:release=120:makeup=2',
      );
    }
    parts.push(`${labels.join('')}concat=n=${options.segments.length}:v=0:a=1,${chain.join(',')}[voice]`);
  }

  if (options.music) {
    const musicChain = [
      `[${musicIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo`,
      `atrim=duration=${seconds(options.outputDurationMs)}`,
      'asetpts=PTS-STARTPTS',
      `volume=${options.music.volumeDb}dB`,
    ];
    if (hasVoice && options.music.ducking) {
      parts.push('[voice]asplit=2[voiceMix][voiceKey]');
      parts.push(`${musicChain.join(',')}[music]`);
      parts.push(
        '[music][voiceKey]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=300[duck]',
      );
      parts.push(
        '[voiceMix][duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]',
      );
    } else if (hasVoice) {
      parts.push(`${musicChain.join(',')}[music]`);
      parts.push(
        '[voice][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]',
      );
    } else {
      parts.push(`${musicChain.join(',')}[mixed]`);
    }
  } else if (hasVoice) {
    parts.push('[voice]anull[mixed]');
  } else {
    return { filterComplex: '', outputLabel: '', hasAudio: false };
  }

  const finalChain: string[] = [];
  if (options.normalize) {
    finalChain.push(buildLoudnormFilter(options.measurement ?? null, options.printJson ?? false));
  }
  parts.push(`[mixed]${finalChain.length ? finalChain.join(',') : 'anull'}[out]`);
  return { filterComplex: parts.join(';'), outputLabel: '[out]', hasAudio: true };
}

export interface AudioPassOptions extends AudioGraphOptions {
  originalPath: string;
  musicPath: string | null;
  /** Ruta de salida AAC; null hace una pasada de medición a null. */
  outputPath: string | null;
}

/** Argumentos FFmpeg (sin el prefijo global) para una pasada de audio. */
export function buildAudioPassArgs(options: AudioPassOptions): {
  args: string[];
  graph: AudioGraph;
} {
  const graph = buildAudioGraph(options);
  if (!graph.hasAudio) return { args: [], graph };
  const args: string[] = [];
  if (options.hasOriginalAudio) args.push('-i', options.originalPath);
  if (options.music) {
    if (!options.musicPath) throw new Error('La música está activada pero no hay ruta de música.');
    if (options.music.loop) args.push('-stream_loop', '-1');
    args.push('-i', options.musicPath);
  }
  args.push('-vn', '-filter_complex', graph.filterComplex, '-map', '[out]');
  if (options.outputPath === null) {
    args.push('-f', 'null', '-');
  } else {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-y', options.outputPath);
  }
  return { args, graph };
}

/** Argumentos del mux final: vídeo intermedio + audio opcional + encode por carril. */
export function buildExportEncodeArgs(input: {
  videoPath: string;
  audioPath: string | null;
  outputPath: string;
  globalArgs: string[];
  videoArgs: string[];
}): string[] {
  return [
    ...input.globalArgs,
    '-i',
    input.videoPath,
    ...(input.audioPath ? ['-i', input.audioPath] : []),
    '-map',
    '0:v:0',
    ...(input.audioPath ? ['-map', '1:a:0'] : []),
    ...input.videoArgs,
    '-r',
    '30',
    '-pix_fmt',
    'yuv420p',
    ...(input.audioPath ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'] : []),
    '-movflags',
    '+faststart',
    '-shortest',
    '-y',
    input.outputPath,
  ];
}
