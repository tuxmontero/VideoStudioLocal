import type { EncoderLane, HardwareEncoder, HardwareProbe, LaneConfig } from '@videostudio/shared';
import { ENCODER_LANES } from '@videostudio/shared';
import type { Db } from './client.js';

interface ProbeRow {
  id: string;
  probed_at: number;
  ffmpeg_version: string | null;
  gpu_name: string | null;
  gpu_driver: string | null;
  gpu_memory_mb: number | null;
  summary_json: string;
}

interface EncoderRow {
  encoder: string;
  device: string;
  lane: EncoderLane;
  status: 'ok' | 'fail';
  error: string | null;
}

interface LaneRow {
  lane: EncoderLane;
  concurrency: number;
  enabled: number;
}

export interface ProbeInsert {
  id: string;
  probedAt: number;
  ffmpegVersion: string | null;
  gpuName: string | null;
  gpuDriver: string | null;
  gpuMemoryMb: number | null;
  summary: { ok: number; total: number; elapsedSeconds: number };
  rawJson: string;
}

export interface HardwareRepo {
  insertProbe(probe: ProbeInsert, encoders: HardwareEncoder[]): void;
  latest(): HardwareProbe | null;
  lanes(): LaneConfig[];
  updateLanes(updates: LaneConfig[]): LaneConfig[];
  /** Conserva los N sondeos más recientes (por defecto 20). */
  prune(keep?: number): number;
}

export function createHardwareRepo(db: Db): HardwareRepo {
  const insertProbeTx = db.transaction((probe: ProbeInsert, encoders: HardwareEncoder[]) => {
    db.prepare(
      `INSERT INTO hardware_probes
         (id, probed_at, ffmpeg_version, gpu_name, gpu_driver, gpu_memory_mb, summary_json, raw_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      probe.id,
      probe.probedAt,
      probe.ffmpegVersion,
      probe.gpuName,
      probe.gpuDriver,
      probe.gpuMemoryMb,
      JSON.stringify(probe.summary),
      probe.rawJson,
    );
    const insertEncoder = db.prepare(
      `INSERT INTO hardware_encoders (probe_id, encoder, device, lane, status, error)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const encoder of encoders) {
      insertEncoder.run(
        probe.id,
        encoder.encoder,
        encoder.device,
        encoder.lane,
        encoder.status,
        encoder.error ?? null,
      );
    }
  });

  const lanesStmt = db.prepare('SELECT lane, concurrency, enabled FROM encoder_lanes');

  const mapLane = (row: LaneRow): LaneConfig => ({
    lane: row.lane,
    concurrency: row.concurrency,
    enabled: row.enabled === 1,
  });

  return {
    insertProbe(probe, encoders) {
      insertProbeTx(probe, encoders);
    },

    latest() {
      const row = db
        .prepare('SELECT * FROM hardware_probes ORDER BY probed_at DESC LIMIT 1')
        .get() as ProbeRow | undefined;
      if (!row) return null;

      const encoders = db
        .prepare(
          `SELECT encoder, device, lane, status, error
             FROM hardware_encoders WHERE probe_id = ?
            ORDER BY lane, encoder`,
        )
        .all(row.id) as EncoderRow[];

      return {
        id: row.id,
        probedAt: row.probed_at,
        ffmpegVersion: row.ffmpeg_version,
        gpuName: row.gpu_name,
        gpuDriver: row.gpu_driver,
        gpuMemoryMb: row.gpu_memory_mb,
        summary: JSON.parse(row.summary_json) as HardwareProbe['summary'],
        encoders: encoders.map((e) => ({
          encoder: e.encoder,
          device: e.device,
          lane: e.lane,
          status: e.status,
          error: e.error,
        })),
      };
    },

    lanes() {
      const rows = lanesStmt.all() as LaneRow[];
      const byLane = new Map(rows.map((row) => [row.lane, mapLane(row)]));
      // Orden canónico, aunque falte alguna fila por una migración futura.
      return ENCODER_LANES.map(
        (lane) => byLane.get(lane) ?? { lane, concurrency: 1, enabled: false },
      );
    },

    updateLanes(updates) {
      const update = db.prepare(
        'UPDATE encoder_lanes SET concurrency = ?, enabled = ?, updated_at = ? WHERE lane = ?',
      );
      const now = Date.now();
      db.transaction(() => {
        for (const item of updates) {
          update.run(item.concurrency, item.enabled ? 1 : 0, now, item.lane);
        }
      })();
      return (db.prepare('SELECT lane, concurrency, enabled FROM encoder_lanes').all() as LaneRow[])
        .map(mapLane)
        .sort((a, b) => ENCODER_LANES.indexOf(a.lane) - ENCODER_LANES.indexOf(b.lane));
    },

    prune(keep = 20) {
      const result = db
        .prepare(
          `DELETE FROM hardware_probes WHERE id NOT IN (
             SELECT id FROM hardware_probes ORDER BY probed_at DESC LIMIT ?
           )`,
        )
        .run(keep);
      return result.changes;
    },
  };
}