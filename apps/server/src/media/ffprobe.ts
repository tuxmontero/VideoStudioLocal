import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface MediaProbe {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  rotation: number;
  raw: string;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  side_data_list?: Array<{ rotation?: number }>;
  tags?: { rotate?: string };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

/** Convierte "30000/1001" en 29.97. */
export function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  const fps = num / den;
  return fps > 0 ? Math.round(fps * 1000) / 1000 : null;
}

export function parseFfprobeJson(stdout: string): MediaProbe {
  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');

  const durationSeconds = Number(parsed.format?.duration);
  const durationMs =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.round(durationSeconds * 1000)
      : null;

  const rotation =
    video?.side_data_list?.find((item) => typeof item.rotation === 'number')?.rotation ??
    (video?.tags?.rotate ? Number(video.tags.rotate) : 0);

  return {
    durationMs,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: parseFrameRate(video?.avg_frame_rate ?? video?.r_frame_rate),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    rotation: Number.isFinite(rotation) ? Math.round(rotation) : 0,
    raw: stdout,
  };
}

export type MediaProbeFn = (file: string) => Promise<MediaProbe>;

/** `ffprobe -print_format json` sobre un fichero local. */
export function createFfprobe(ffprobePath: string, timeoutMs = 30_000): MediaProbeFn {
  return async (file) => {
    const { stdout } = await execFileAsync(
      ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
    );
    return parseFfprobeJson(stdout);
  };
}