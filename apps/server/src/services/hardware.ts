import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { Logger } from 'pino';
import type {
  EncoderLane,
  HardwareProbe,
  LaneConfig,
  LaneUpdate,
  HardwareState,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { HardwareRepo } from '../db/hardware.js';
import { runHardwareProbe } from '../hardware/probe.js';
import type { EventHub } from '../ws/hub.js';

const execFileAsync = promisify(execFile);

interface GpuInfo {
  name: string | null;
  driver: string | null;
  memoryMb: number | null;
}

/** `nvidia-smi` es opcional: sin GPU NVIDIA el panel sigue funcionando. */
export async function readNvidiaInfo(): Promise<GpuInfo> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'],
      { timeout: 4000 },
    );
    const [name, driver, memory] = (stdout.split('\n')[0] ?? '').split(',').map((v) => v.trim());
    const memoryMb = Number.parseInt(memory ?? '', 10);
    return {
      name: name || null,
      driver: driver || null,
      memoryMb: Number.isFinite(memoryMb) ? memoryMb : null,
    };
  } catch {
    return { name: null, driver: null, memoryMb: null };
  }
}

interface HardwareDeps {
  config: Config;
  repo: HardwareRepo;
  hub: EventHub;
  logger: Logger;
  inUse: () => Record<EncoderLane, number>;
}

/**
 * Sondeo de hardware y estado de los carriles.
 * El sondeo es caro (codifica de verdad): solo uno a la vez y bajo demanda,
 * salvo el primer arranque, que se lanza en segundo plano si no hay datos.
 */
export class HardwareService {
  private inFlight: Promise<HardwareProbe> | null = null;

  constructor(private readonly deps: HardwareDeps) {}

  get isProbing(): boolean {
    return this.inFlight !== null;
  }

  state(): HardwareState {
    return {
      probe: this.deps.repo.latest(),
      lanes: this.deps.repo.lanes(),
      inUse: this.deps.inUse(),
    };
  }

  lanes(): LaneConfig[] {
    return this.deps.repo.lanes();
  }

  updateLanes(update: LaneUpdate): LaneConfig[] {
    return this.deps.repo.updateLanes(update.lanes);
  }

  /** Capacidades del último sondeo (null si nunca se ha ejecutado). */
  capabilities(): HardwareProbe['encoders'] | null {
    return this.deps.repo.latest()?.encoders ?? null;
  }

  probe(): Promise<HardwareProbe> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runProbe().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** Primer arranque: sondea en segundo plano para que el planner tenga datos. */
  ensureProbe(): void {
    if (this.deps.repo.latest()) return;
    void this.probe().catch((error: unknown) => {
      this.deps.logger.warn({ error: String(error) }, 'sondeo inicial de hardware fallido');
    });
  }

  private async runProbe(): Promise<HardwareProbe> {
    const { config, repo, hub } = this.deps;
    hub.broadcast({ topic: 'hardware', type: 'probe.started', payload: null });

    try {
      const [result, gpu] = await Promise.all([
        runHardwareProbe({ probePath: config.GPU_PROBE_PATH, ffmpegPath: config.FFMPEG_PATH }),
        readNvidiaInfo(),
      ]);

      const id = randomUUID();
      const probedAt = Date.now();
      repo.insertProbe(
        {
          id,
          probedAt,
          ffmpegVersion: result.ffmpegVersion,
          gpuName: gpu.name,
          gpuDriver: gpu.driver,
          gpuMemoryMb: gpu.memoryMb,
          summary: result.summary,
          rawJson: result.raw,
        },
        result.encoders,
      );
      repo.prune(20);

      const probe: HardwareProbe = {
        id,
        probedAt,
        ffmpegVersion: result.ffmpegVersion,
        gpuName: gpu.name,
        gpuDriver: gpu.driver,
        gpuMemoryMb: gpu.memoryMb,
        summary: result.summary,
        encoders: result.encoders,
      };

      this.deps.logger.info(
        { ok: probe.summary.ok, total: probe.summary.total },
        'sondeo de hardware completado',
      );
      hub.broadcast({ topic: 'hardware', type: 'probe.finished', payload: probe });
      return probe;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.logger.warn({ error: message }, 'sondeo de hardware fallido');
      hub.broadcast({ topic: 'hardware', type: 'probe.failed', payload: { error: message } });
      throw error;
    }
  }
}