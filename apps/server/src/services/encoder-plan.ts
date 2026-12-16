import type { EncoderLane, HardwareEncoder, LaneConfig } from '@videostudio/shared';

export type JobKind = 'proxy' | 'thumbnail' | 'export';
export type VideoCodec = 'h264' | 'hevc';

/**
 * Orden de preferencia por tipo de trabajo. Los proxies van a QSV/VAAPI porque
 * NVENC se reserva para los exports finales (más calidad por vatio y menos
 * presión sobre el carril que comparte VRAM con Whisper).
 */
export const LANE_PREFERENCE: Record<JobKind, EncoderLane[]> = {
  proxy: ['qsv', 'vaapi', 'cpu'],
  thumbnail: ['cpu', 'qsv', 'vaapi'],
  export: ['nvenc', 'qsv', 'vaapi', 'cpu'],
};

export interface LaneUsage {
  lane: EncoderLane;
  concurrency: number;
  enabled: boolean;
}

export interface PlanRequest {
  kind: JobKind;
  codec?: VideoCodec;
  /** Fuerza un carril concreto (ajustes avanzados). */
  lane?: EncoderLane;
  forceCpu?: boolean;
  /** Altura de salida para el filtro de escalado (proxy 720p vertical). */
  height?: number;
  /** Calidad: global_quality / -cq / -crf. */
  quality?: number;
  /** Filtro de vídeo previo al hwupload (por defecto, escalado). */
  filter?: string;
}

export interface PlanDecision {
  lane: EncoderLane;
  encoder: string;
  device: string;
  /** Opciones globales: van ANTES de `-i`. */
  globalArgs: string[];
  /** Opciones de vídeo: van DESPUÉS de `-i`. */
  videoArgs: string[];
  reason: string;
}

export type PlanOutcome =
  | { ok: true; decision: PlanDecision }
  | { ok: false; reason: 'no-probe' | 'no-capability' | 'no-lane-enabled' | 'lanes-busy'; detail: string };

const ENCODER_NAMES: Record<VideoCodec, Record<EncoderLane, string>> = {
  h264: {
    nvenc: 'h264_nvenc',
    qsv: 'h264_qsv',
    vaapi: 'h264_vaapi',
    cpu: 'libx264',
  },
  hevc: {
    nvenc: 'hevc_nvenc',
    qsv: 'hevc_qsv',
    vaapi: 'hevc_vaapi',
    cpu: 'libx265',
  },
};

export function encoderName(codec: VideoCodec, lane: EncoderLane): string {
  return ENCODER_NAMES[codec][lane];
}

/** Argumentos de FFmpeg para codificar en un carril concreto. */
export function buildVideoArgs(
  lane: EncoderLane,
  codec: VideoCodec,
  options: { filter?: string; quality?: number; device?: string } = {},
): { globalArgs: string[]; videoArgs: string[] } {
  const quality = options.quality ?? 26;
  const device = options.device ?? '';
  const filter = options.filter;

  const chain = (...parts: string[]): string | null => {
    const all = [filter, ...parts].filter((part): part is string => Boolean(part));
    return all.length ? all.join(',') : null;
  };

  if (lane === 'nvenc') {
    const vf = chain();
    return {
      globalArgs: [],
      videoArgs: [
        ...(vf ? ['-vf', vf] : []),
        '-c:v',
        encoderName(codec, 'nvenc'),
        '-preset',
        'p5',
        '-tune',
        'hq',
        '-rc',
        'vbr',
        '-cq',
        String(quality),
        '-b:v',
        '0',
      ],
    };
  }

  if (lane === 'qsv') {
    const vf = chain('format=nv12', 'hwupload=extra_hw_frames=64');
    return {
      globalArgs: ['-init_hw_device', `qsv=hw:${device}`, '-filter_hw_device', 'hw'],
      videoArgs: [
        ...(vf ? ['-vf', vf] : []),
        '-c:v',
        encoderName(codec, 'qsv'),
        '-preset',
        'medium',
        '-global_quality',
        String(quality),
      ],
    };
  }

  if (lane === 'vaapi') {
    const vf = chain('format=nv12', 'hwupload');
    return {
      globalArgs: ['-vaapi_device', device],
      videoArgs: [
        ...(vf ? ['-vf', vf] : []),
        '-c:v',
        encoderName(codec, 'vaapi'),
        '-global_quality',
        String(quality),
      ],
    };
  }

  const vf = chain();
  return {
    globalArgs: [],
    videoArgs: [
      ...(vf ? ['-vf', vf] : []),
      '-c:v',
      encoderName(codec, 'cpu'),
      '-preset',
      'veryfast',
      '-crf',
      String(quality),
    ],
  };
}

const note = (lane: EncoderLane, detail: string): string => `${lane}: ${detail}`;

/**
 * Decide carril, encoder y argumentos. Función pura: todo entra por parámetro,
 * así que la matriz completa se puede probar sin FFmpeg ni GPU.
 *
 * - Solo se usan encoders `ok` del último sondeo.
 * - Se respeta `concurrency` y `enabled` de `encoder_lanes`.
 * - Si ningún carril tiene hueco, devuelve `lanes-busy` (el job espera).
 */
export function planEncoder(
  request: PlanRequest,
  capabilities: HardwareEncoder[] | null,
  lanes: LaneUsage[],
  inUse: Record<EncoderLane, number>,
): PlanOutcome {
  if (!capabilities || capabilities.length === 0) {
    return {
      ok: false,
      reason: 'no-probe',
      detail: 'No hay sondeo de hardware. Ejecuta "Probar hardware" en el panel o `make check-gpu`.',
    };
  }

  const codec = request.codec ?? 'h264';
  const order = request.forceCpu
    ? (['cpu'] as EncoderLane[])
    : request.lane
      ? [request.lane]
      : LANE_PREFERENCE[request.kind];

  const usable = capabilities.filter((capability) => capability.status === 'ok');
  const skipped: string[] = [];
  let viable = 0;
  let busy = 0;

  for (const lane of order) {
    const config = lanes.find((item) => item.lane === lane);
    if (!config || !config.enabled || config.concurrency <= 0) {
      skipped.push(note(lane, 'deshabilitado'));
      continue;
    }

    const encoder = encoderName(codec, lane);
    const capability = usable.find(
      (item) => item.lane === lane && item.encoder === encoder,
    );
    if (!capability) {
      skipped.push(note(lane, `sin ${encoder} operativo en el último sondeo`));
      continue;
    }

    viable += 1;
    const used = inUse[lane] ?? 0;
    if (used >= config.concurrency) {
      busy += 1;
      skipped.push(note(lane, `ocupado (${used}/${config.concurrency})`));
      continue;
    }

    const built = buildVideoArgs(lane, codec, {
      filter: request.filter,
      quality: request.quality,
      device: capability.device,
    });
    const where = capability.device ? ` en ${capability.device}` : '';
    const chosen = `${lane}${where} (${used}/${config.concurrency})`;
    return {
      ok: true,
      decision: {
        lane,
        encoder,
        device: capability.device,
        globalArgs: built.globalArgs,
        videoArgs: built.videoArgs,
        reason: skipped.length ? `${chosen}; descartado ${skipped.join(', ')}` : chosen,
      },
    };
  }

  if (viable > 0 && busy === viable) {
    return {
      ok: false,
      reason: 'lanes-busy',
      detail: `Todos los carriles utilizables están ocupados (${skipped.join(', ')}).`,
    };
  }

  const anyEnabled = lanes.some((item) => item.enabled && item.concurrency > 0);
  if (!anyEnabled) {
    return {
      ok: false,
      reason: 'no-lane-enabled',
      detail: 'Todos los carriles están deshabilitados o con concurrencia 0.',
    };
  }

  return {
    ok: false,
    reason: 'no-capability',
    detail: `Ningún carril puede codificar ${codec}: ${skipped.join(', ') || 'sin datos'}.`,
  };
}