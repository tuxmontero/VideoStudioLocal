import type { EncoderLane, LaneConfig } from '@videostudio/shared';
import { ENCODER_LANES } from '@videostudio/shared';

const zero = (): Record<EncoderLane, number> => ({ nvenc: 0, qsv: 0, vaapi: 0, cpu: 0 });

/**
 * Contabilidad de carriles en memoria. `planEncoder` recibe una foto de
 * `snapshot()` y, justo después, se llama a `tryAcquire()` sin ningún `await`
 * en medio: no hay carrera posible entre decidir y reservar.
 */
export class LaneScheduler {
  private active = zero();

  constructor(private readonly readLanes: () => LaneConfig[]) {}

  snapshot(): Record<EncoderLane, number> {
    return { ...this.active };
  }

  capacity(lane: EncoderLane): number {
    const config = this.readLanes().find((item) => item.lane === lane);
    return config && config.enabled ? config.concurrency : 0;
  }

  /** Reserva un hueco o devuelve null si el carril está lleno. */
  tryAcquire(lane: EncoderLane): (() => void) | null {
    if (this.active[lane] >= this.capacity(lane)) return null;
    this.active[lane] += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active[lane] = Math.max(0, this.active[lane] - 1);
    };
  }

  /** Liberación defensiva para el apagado del servidor. */
  reset(): void {
    this.active = zero();
  }

  get totals(): Record<EncoderLane, number> {
    return this.snapshot();
  }
}

export { ENCODER_LANES };