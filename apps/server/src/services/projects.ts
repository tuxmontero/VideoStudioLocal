import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  MIN_CUT_MS,
  deriveTimeline,
  mergeFillerRanges,
  selectionToRange,
  type CutReason,
  type EdlCutRecord,
  type Project,
  type ProjectDetail,
  type ProjectSummary,
  type ProjectVersion,
  type SilenceDetection,
  type SilencePreset,
  type Timeline,
} from '@videostudio/shared';
import type { Db } from '../db/client.js';
import type { CutsRepo } from '../db/edl-cuts.js';
import type { ProjectsRepo } from '../db/projects.js';
import type { SilencesRepo } from '../db/silences.js';
import type { TranscriptsRepo } from '../db/transcripts.js';
import type { VersionsRepo } from '../db/versions.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';

interface ProjectServiceDeps {
  db: Db;
  projects: ProjectsRepo;
  cuts: CutsRepo;
  versions: VersionsRepo;
  silences: SilencesRepo;
  transcripts: TranscriptsRepo;
  videos: VideosRepo;
  logger: Logger;
}

export interface CutSnapshotEntry {
  id: string;
  sourceInMs: number;
  sourceOutMs: number;
  enabled: boolean;
  reason: CutReason;
  payload: unknown;
}

const toTimeline = (cuts: readonly EdlCutRecord[], durationMs: number): Timeline =>
  deriveTimeline(
    cuts.map((cut) => ({
      id: cut.id,
      sourceInMs: cut.sourceInMs,
      sourceOutMs: cut.sourceOutMs,
      enabled: cut.enabled,
      reason: cut.reason,
    })),
    durationMs,
  );

/** Cortes de un proyecto como foto para `edl_versions`. */
const toSnapshot = (cuts: readonly EdlCutRecord[]): string =>
  JSON.stringify(
    cuts.map((cut): CutSnapshotEntry => ({
      id: cut.id,
      sourceInMs: cut.sourceInMs,
      sourceOutMs: cut.sourceOutMs,
      enabled: cut.enabled,
      reason: cut.reason,
      payload: cut.payload,
    })),
  );

const stripExtension = (name: string): string => name.replace(/\.[^./\\]+$/, '');

/**
 * Proyectos y su EDL. Toda mutación de cortes termina con una versión nueva:
 * el historial es la garantía de que nada se pierde sin querer.
 */
export class ProjectService {
  constructor(private readonly deps: ProjectServiceDeps) {}

  list(): ProjectSummary[] {
    const rows = this.deps.projects.list();
    const cuts = this.deps.cuts.byProjects(rows.map((row) => row.project.id));
    const byProject = new Map<string, EdlCutRecord[]>();
    for (const cut of cuts) {
      const list = byProject.get(cut.projectId);
      if (list) list.push(cut);
      else byProject.set(cut.projectId, [cut]);
    }

    return rows.map((row) => {
      const projectCuts = byProject.get(row.project.id) ?? [];
      const timeline = toTimeline(projectCuts, row.sourceDurationMs);
      return {
        ...row.project,
        originalName: row.originalName,
        thumbnailPath: row.thumbnailPath,
        sourceDurationMs: row.sourceDurationMs,
        outputDurationMs: timeline.outputDurationMs,
        cutCount: projectCuts.length,
        activeCutCount: projectCuts.filter((cut) => cut.enabled).length,
      };
    });
  }

  detail(id: string): ProjectDetail {
    const project = this.requireProject(id);
    const video = this.deps.videos.byId(project.videoId);
    if (!video) throw new HttpError(404, 'El vídeo del proyecto ya no existe.');

    const cuts = this.deps.cuts.list(id);
    return {
      ...project,
      video,
      cuts,
      timeline: toTimeline(cuts, video.durationMs ?? 0),
    };
  }

  create(input: { videoId: string; name?: string }): ProjectDetail {
    const video = this.deps.videos.byId(input.videoId);
    if (!video) throw new HttpError(404, 'Vídeo no encontrado.');
    if (!video.durationMs) {
      throw new HttpError(422, 'El vídeo no tiene duración conocida; vuelve a prepararlo.');
    }
    if (this.deps.projects.byVideo(video.id)) {
      throw new HttpError(409, 'Ese vídeo ya tiene un proyecto.', { videoId: video.id });
    }

    const project = this.deps.projects.insert({
      id: randomUUID(),
      name: input.name?.trim() || stripExtension(video.originalName),
      videoId: video.id,
      silencePreset: 'normal',
    });

    this.snapshot(project.id, 'creación');
    this.deps.logger.info({ projectId: project.id, videoId: video.id }, 'proyecto creado');
    return this.detail(project.id);
  }

  update(id: string, patch: { name?: string; silencePreset?: SilencePreset }): Project {
    this.requireProject(id);
    const updated = this.deps.projects.update(id, patch);
    if (!updated) throw new HttpError(404, 'Proyecto no encontrado.');
    return updated;
  }

  remove(id: string): void {
    this.requireProject(id);
    this.deps.projects.delete(id);
    this.deps.logger.info({ projectId: id }, 'proyecto eliminado (el vídeo sigue intacto)');
  }

  addCut(
    id: string,
    input: { sourceInMs: number; sourceOutMs: number; reason?: CutReason; enabled?: boolean },
  ): ProjectDetail {
    const duration = this.durationOf(id);
    this.validateRange(duration, input.sourceInMs, input.sourceOutMs);

    this.deps.db.transaction(() => {
      this.deps.cuts.insert({
        id: randomUUID(),
        projectId: id,
        sourceInMs: input.sourceInMs,
        sourceOutMs: input.sourceOutMs,
        enabled: input.enabled ?? true,
        reason: input.reason ?? 'manual',
        payload: { origin: 'manual' },
      });
      this.deps.projects.touch(id);
      this.snapshot(id, 'corte manual');
    })();

    return this.detail(id);
  }

  updateCut(
    id: string,
    cutId: string,
    patch: { sourceInMs?: number; sourceOutMs?: number; enabled?: boolean },
  ): ProjectDetail {
    const cut = this.requireCut(id, cutId);
    const duration = this.durationOf(id);
    const sourceInMs = patch.sourceInMs ?? cut.sourceInMs;
    const sourceOutMs = patch.sourceOutMs ?? cut.sourceOutMs;
    if (patch.sourceInMs !== undefined || patch.sourceOutMs !== undefined) {
      this.validateRange(duration, sourceInMs, sourceOutMs);
    }

    this.deps.db.transaction(() => {
      this.deps.cuts.update(cutId, patch);
      this.deps.projects.touch(id);
      this.snapshot(id, patch.enabled === undefined ? 'editar corte' : 'activar/desactivar');
    })();

    return this.detail(id);
  }

  deleteCut(id: string, cutId: string): ProjectDetail {
    this.requireCut(id, cutId);
    this.deps.db.transaction(() => {
      this.deps.cuts.delete(cutId);
      this.deps.projects.touch(id);
      this.snapshot(id, 'borrar corte');
    })();
    return this.detail(id);
  }

  bulkToggle(id: string, ids: string[], enabled: boolean): ProjectDetail {
    this.requireProject(id);
    this.deps.db.transaction(() => {
      const changed = this.deps.cuts.setEnabledMany(id, ids, enabled);
      if (changed === 0) throw new HttpError(404, 'Ninguno de esos cortes pertenece al proyecto.');
      this.deps.projects.touch(id);
      this.snapshot(id, enabled ? 'activar cortes' : 'desactivar cortes');
    })();
    return this.detail(id);
  }

  silences(id: string): SilenceDetection[] {
    this.requireProject(id);
    return this.deps.silences.list(id);
  }

  /** Convierte una detección en cortes reales. Nada se aplica sin esta llamada. */
  applySilence(id: string, detectionId: string, rangeIndexes?: number[]): ProjectDetail {
    const project = this.requireProject(id);
    const detection = this.deps.silences.byId(detectionId);
    if (!detection || detection.projectId !== id) {
      throw new HttpError(404, 'Detección no encontrada para este proyecto.');
    }
    if (detection.appliedAt) {
      throw new HttpError(409, 'Esa detección ya se aplicó. Vuelve a detectar si quieres repetirla.');
    }

    const duration = this.durationOf(id);
    const indexes = rangeIndexes ?? detection.ranges.map((_, index) => index);
    const chosen = indexes.map((index) => {
      const range = detection.ranges[index];
      if (!range) throw new HttpError(400, `El índice ${index} no existe en la detección.`);
      return range;
    });

    const cuts = chosen
      .map((range) => ({ sourceInMs: range.startMs, sourceOutMs: range.endMs }))
      .filter((range) => range.sourceOutMs - range.sourceInMs >= MIN_CUT_MS)
      .map((range) => ({
        ...range,
        sourceOutMs: Math.min(range.sourceOutMs, duration),
      }))
      .filter((range) => range.sourceOutMs - range.sourceInMs >= MIN_CUT_MS);

    if (!cuts.length) {
      throw new HttpError(400, `Ningún silencio supera el mínimo de ${MIN_CUT_MS} ms.`);
    }

    this.deps.db.transaction(() => {
      this.deps.cuts.insertMany(
        cuts.map((range) => ({
          id: randomUUID(),
          projectId: id,
          sourceInMs: range.sourceInMs,
          sourceOutMs: range.sourceOutMs,
          enabled: true,
          reason: 'silence' as const,
          payload: { detectionId, preset: project.silencePreset, params: detection.params },
        })),
      );
      this.deps.silences.markApplied(detectionId);
      this.deps.projects.touch(id);
      this.snapshot(id, `silencios: ${project.silencePreset}`);
    })();

    this.deps.logger.info({ projectId: id, cuts: cuts.length }, 'cortes de silencio aplicados');
    return this.detail(id);
  }

  /**
   * Corte a partir de una selección de palabras de la transcripción.
   * El padding se acota a las palabras vecinas para no comerse el habla de al lado.
   */
  addCutFromText(
    id: string,
    input: { startIndex: number; endIndex: number; paddingMs?: number },
  ): { project: ProjectDetail; created: number; skipped: number } {
    const project = this.requireProject(id);
    const duration = this.durationOf(id);
    const transcript = this.requireTranscript(project.videoId);
    const words = this.deps.transcripts.words(project.videoId);
    const paddingMs = input.paddingMs ?? 80;

    const range = selectionToRange(words, input.startIndex, input.endIndex, {
      paddingMs,
      sourceDurationMs: duration,
    });
    if (!range) {
      throw new HttpError(
        400,
        'Selección fuera de la transcripción o demasiado corta para cortarla.',
      );
    }
    this.validateRange(duration, range.sourceInMs, range.sourceOutMs);

    const payload = {
      origin: 'text',
      transcriptId: transcript.id,
      startIndex: input.startIndex,
      endIndex: input.endIndex,
      paddingMs,
    };
    const existing = this.deps.cuts.list(id);
    const duplicate = existing.find((cut) => {
      if (cut.reason !== 'text_selection') return false;
      const stored = cut.payload as { startIndex?: number; endIndex?: number } | null;
      return stored?.startIndex === input.startIndex && stored?.endIndex === input.endIndex;
    });
    if (duplicate) {
      return { project: this.detail(id), created: 0, skipped: 1 };
    }

    this.deps.db.transaction(() => {
      this.deps.cuts.insert({
        id: randomUUID(),
        projectId: id,
        sourceInMs: range.sourceInMs,
        sourceOutMs: range.sourceOutMs,
        enabled: true,
        reason: 'text_selection',
        payload,
      });
      this.deps.projects.touch(id);
      this.snapshot(id, 'corte por texto');
    })();

    this.deps.logger.info(
      { projectId: id, words: input.endIndex - input.startIndex + 1 },
      'corte por texto añadido',
    );
    return { project: this.detail(id), created: 1, skipped: 0 };
  }

  /**
   * Quita muletillas marcadas en la transcripción. Sin `wordIndexes` usa todas;
   * las que ya estén cubiertas por un corte activo se omiten.
   */
  removeFillers(
    id: string,
    input: { wordIndexes?: number[] },
  ): { project: ProjectDetail; created: number; skipped: number } {
    const project = this.requireProject(id);
    const duration = this.durationOf(id);
    const transcript = this.requireTranscript(project.videoId);
    const words = this.deps.transcripts.words(project.videoId);

    let selected: Set<number> | null = null;
    if (input.wordIndexes?.length) {
      selected = new Set(input.wordIndexes);
      for (const index of selected) {
        const word = words[index];
        if (!word) throw new HttpError(400, `La palabra ${index} no existe en la transcripción.`);
        if (!word.isFiller) {
          throw new HttpError(400, `La palabra ${index} no está marcada como muletilla.`);
        }
      }
    }

    const flagged = words.map((word) => ({
      word: word.word,
      startMs: word.startMs,
      endMs: word.endMs,
      isFiller: word.isFiller && (selected === null || selected.has(word.idx)),
    }));
    let ranges = mergeFillerRanges(flagged).map((range) => ({
      sourceInMs: range.sourceInMs,
      sourceOutMs: Math.min(range.sourceOutMs, duration),
      startIndex: range.startIndex,
      endIndex: range.endIndex,
    }));

    const existing = this.deps.cuts.list(id).filter((cut) => cut.enabled);
    const covers = (
      cut: { sourceInMs: number; sourceOutMs: number },
      range: { sourceInMs: number; sourceOutMs: number },
    ): boolean => cut.sourceInMs <= range.sourceInMs && cut.sourceOutMs >= range.sourceOutMs;

    const kept: typeof ranges = [];
    let skipped = 0;
    for (const range of ranges) {
      if (existing.some((cut) => covers(cut, range)) || kept.some((cut) => covers(cut, range))) {
        skipped += 1;
      } else {
        kept.push(range);
      }
    }
    ranges = kept;
    if (ranges.length) {
      this.deps.db.transaction(() => {
        this.deps.cuts.insertMany(
          ranges.map((range) => ({
            id: randomUUID(),
            projectId: id,
            sourceInMs: range.sourceInMs,
            sourceOutMs: range.sourceOutMs,
            enabled: true,
            reason: 'filler' as const,
            payload: {
              origin: 'fillers',
              transcriptId: transcript.id,
              startIndex: range.startIndex,
              endIndex: range.endIndex,
            },
          })),
        );
        this.deps.projects.touch(id);
        this.snapshot(id, `muletillas: ${ranges.length}`);
      })();
    } else if (!skipped) {
      throw new HttpError(400, 'No hay muletillas que cortar en esta transcripción.');
    }

    this.deps.logger.info(
      { projectId: id, created: ranges.length, skipped },
      'muletillas convertidas en cortes',
    );
    return { project: this.detail(id), created: ranges.length, skipped };
  }

  versions(id: string): ProjectVersion[] {
    this.requireProject(id);
    return this.deps.versions.list(id);
  }

  /** Restaurar no viaja al pasado: añade una versión con ese snapshot. */
  restore(id: string, versionId: string): ProjectDetail {
    this.requireProject(id);
    const version = this.deps.versions.byId(versionId);
    if (!version || version.projectId !== id) {
      throw new HttpError(404, 'Versión no encontrada para este proyecto.');
    }
    const snapshotJson = this.deps.versions.snapshot(versionId);
    if (!snapshotJson) throw new HttpError(404, 'La versión está vacía.');

    const entries = JSON.parse(snapshotJson) as CutSnapshotEntry[];
    this.deps.db.transaction(() => {
      this.deps.cuts.deleteByProject(id);
      if (entries.length) {
        this.deps.cuts.insertMany(
          entries.map((entry) => ({
            id: entry.id,
            projectId: id,
            sourceInMs: entry.sourceInMs,
            sourceOutMs: entry.sourceOutMs,
            enabled: entry.enabled,
            reason: entry.reason,
            payload: entry.payload,
          })),
        );
      }
      this.deps.projects.touch(id);
      this.snapshot(id, `restaurar ${versionId.slice(0, 8)}`);
    })();

    this.deps.logger.info({ projectId: id, versionId }, 'EDL restaurada');
    return this.detail(id);
  }

  // --- Internos -------------------------------------------------------------

  private snapshot(projectId: string, label: string): ProjectVersion {
    const cuts = this.deps.cuts.list(projectId);
    const parent = this.deps.versions.latest(projectId);
    const version = this.deps.versions.insert({
      id: randomUUID(),
      projectId,
      parentId: parent?.id ?? null,
      snapshotJson: toSnapshot(cuts),
      label,
    });
    this.deps.versions.prune(projectId, 100);
    return version;
  }

  private requireProject(id: string): Project {
    const project = this.deps.projects.byId(id);
    if (!project) throw new HttpError(404, 'Proyecto no encontrado.');
    return project;
  }

  private requireTranscript(videoId: string): { id: string } {
    const transcript = this.deps.transcripts.byVideo(videoId);
    if (!transcript) {
      throw new HttpError(404, 'Ese vídeo todavía no tiene transcripción.');
    }
    return transcript;
  }

  private requireCut(id: string, cutId: string): EdlCutRecord {
    this.requireProject(id);
    const cut = this.deps.cuts.byId(cutId);
    if (!cut || cut.projectId !== id) throw new HttpError(404, 'Corte no encontrado.');
    return cut;
  }

  private durationOf(id: string): number {
    const project = this.requireProject(id);
    const video = this.deps.videos.byId(project.videoId);
    if (!video?.durationMs) {
      throw new HttpError(422, 'El vídeo no tiene duración conocida.');
    }
    return video.durationMs;
  }

  private validateRange(durationMs: number, sourceInMs: number, sourceOutMs: number): void {
    if (sourceOutMs <= sourceInMs) {
      throw new HttpError(400, 'El corte termina antes de empezar.');
    }
    if (sourceOutMs - sourceInMs < MIN_CUT_MS) {
      throw new HttpError(400, `Un corte de menos de ${MIN_CUT_MS} ms sonaría a chasquido.`);
    }
    if (sourceOutMs > durationMs) {
      throw new HttpError(
        400,
        `El corte termina fuera del vídeo (${sourceOutMs} ms > ${durationMs} ms).`,
      );
    }
  }
}