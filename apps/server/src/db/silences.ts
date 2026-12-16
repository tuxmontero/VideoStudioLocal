import type { SilenceDetection, SilencePreset, SilenceRangeRecord } from '@videostudio/shared';
import type { Db } from './client.js';

interface DetectionRow {
  id: string;
  project_id: string;
  job_id: string | null;
  preset: SilencePreset;
  params_json: string;
  ranges_json: string;
  mean_volume_db: number | null;
  applied_at: number | null;
  created_at: number;
}

export interface SilenceParamsRecord {
  noiseDb: number;
  minDurationMs: number;
  paddingMs: number;
  gainDb: number;
}

const parseJson = <T>(json: string, fallback: T): T => {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
};

const mapDetection = (row: DetectionRow): SilenceDetection => ({
  id: row.id,
  projectId: row.project_id,
  jobId: row.job_id,
  preset: row.preset,
  params: parseJson<SilenceParamsRecord>(row.params_json, {
    noiseDb: -35,
    minDurationMs: 450,
    paddingMs: 100,
    gainDb: 0,
  }),
  ranges: parseJson<SilenceRangeRecord[]>(row.ranges_json, []),
  meanVolumeDb: row.mean_volume_db,
  appliedAt: row.applied_at,
  createdAt: row.created_at,
});

export interface SilencesRepo {
  insert(detection: {
    id: string;
    projectId: string;
    jobId: string | null;
    preset: SilencePreset;
    params: SilenceParamsRecord;
    ranges: SilenceRangeRecord[];
    meanVolumeDb: number | null;
  }): SilenceDetection;
  byId(id: string): SilenceDetection | null;
  list(projectId: string, limit?: number): SilenceDetection[];
  markApplied(id: string): void;
}

export function createSilencesRepo(db: Db): SilencesRepo {
  const readOne = db.prepare('SELECT * FROM silence_detections WHERE id = ?');

  return {
    insert(detection) {
      db.prepare(
        `INSERT INTO silence_detections
           (id, project_id, job_id, preset, params_json, ranges_json, mean_volume_db,
            applied_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      ).run(
        detection.id,
        detection.projectId,
        detection.jobId,
        detection.preset,
        JSON.stringify(detection.params),
        JSON.stringify(detection.ranges),
        detection.meanVolumeDb,
        Date.now(),
      );
      const row = readOne.get(detection.id) as DetectionRow | undefined;
      if (!row) throw new Error('No se pudo leer la detección recién creada.');
      return mapDetection(row);
    },

    byId(id) {
      const row = readOne.get(id) as DetectionRow | undefined;
      return row ? mapDetection(row) : null;
    },

    list(projectId, limit = 5) {
      const rows = db
        .prepare(
          `SELECT * FROM silence_detections WHERE project_id = ?
            ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(projectId, limit) as DetectionRow[];
      return rows.map(mapDetection);
    },

    markApplied(id) {
      db.prepare('UPDATE silence_detections SET applied_at = ? WHERE id = ?').run(Date.now(), id);
    },
  };
}