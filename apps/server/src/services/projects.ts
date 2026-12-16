import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  AnnotationConfigSchema,
  CreateOverlayBodySchema,
  MIN_CUT_MS,
  MediaOverlayConfigSchema,
  UpdateOverlayBodySchema,
  computeOverlayState,
  deriveTimeline,
  isRangeRemoved,
  mergeFillerRanges,
  selectionToRange,
  type CutReason,
  type AnnotationConfig,
  type EdlCut,
  type EdlCutRecord,
  type MediaOverlayConfig,
  type OverlayAnchorInput,
  type OverlayRecord,
  type Project,
  type ProjectDetail,
  type ProjectSummary,
  type ProjectVersion,
  type SilenceDetection,
  type SilencePreset,
  type SuggestedCut,
  type SuggestedOverlay,
  type Timeline,
} from '@videostudio/shared';
import type { Db } from '../db/client.js';
import type { CutsRepo } from '../db/edl-cuts.js';
import type { MediaRepo } from '../db/media.js';
import type { OverlaysRepo, OverlayRowRecord } from '../db/overlays.js';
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
  overlays: OverlaysRepo;
  media: MediaRepo;
  videos: VideosRepo;
  logger: Logger;
}

const MIN_OVERLAY_MS = 100;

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

export interface OverlaySnapshotEntry {
  id: string;
  kind: OverlayRowRecord['kind'];
  mediaId: string | null;
  label: string | null;
  anchorKind: OverlayRowRecord['anchorKind'];
  wordStartIdx: number | null;
  wordEndIdx: number | null;
  sourceStartMs: number;
  sourceEndMs: number;
  config: unknown;
}

/**
 * Foto de la EDL para `edl_versions`: cortes + overlays. Las versiones de
 * F2-F4 son un array de cortes (se leen como overlays vacíos).
 */
const toSnapshot = (cuts: readonly EdlCutRecord[], overlays: readonly OverlayRowRecord[]): string =>
  JSON.stringify({
    version: 2,
    cuts: cuts.map(
      (cut): CutSnapshotEntry => ({
        id: cut.id,
        sourceInMs: cut.sourceInMs,
        sourceOutMs: cut.sourceOutMs,
        enabled: cut.enabled,
        reason: cut.reason,
        payload: cut.payload,
      }),
    ),
    overlays: overlays.map((overlay): OverlaySnapshotEntry => {
      let config: unknown = null;
      try {
        config = JSON.parse(overlay.configJson);
      } catch {
        config = null;
      }
      return {
        id: overlay.id,
        kind: overlay.kind,
        mediaId: overlay.mediaId,
        label: overlay.label,
        anchorKind: overlay.anchorKind,
        wordStartIdx: overlay.wordStartIdx,
        wordEndIdx: overlay.wordEndIdx,
        sourceStartMs: overlay.sourceStartMs,
        sourceEndMs: overlay.sourceEndMs,
        config,
      };
    }),
  });

const parseSnapshot = (json: string): { cuts: CutSnapshotEntry[]; overlays: OverlaySnapshotEntry[] } => {
  const parsed = JSON.parse(json) as unknown;
  if (Array.isArray(parsed)) return { cuts: parsed as CutSnapshotEntry[], overlays: [] };
  if (parsed && typeof parsed === 'object') {
    const snapshot = parsed as {
      version?: number;
      cuts?: CutSnapshotEntry[];
      overlays?: OverlaySnapshotEntry[];
    };
    return {
      cuts: Array.isArray(snapshot.cuts) ? snapshot.cuts : [],
      overlays: Array.isArray(snapshot.overlays) ? snapshot.overlays : [],
    };
  }
  return { cuts: [], overlays: [] };
};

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
    const duration = video.durationMs ?? 0;
    const timeline = toTimeline(cuts, duration);
    return {
      ...project,
      video,
      cuts,
      overlays: this.resolvedOverlays(id, project.videoId, cuts, timeline, duration),
      timeline,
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
    input: {
      sourceInMs: number;
      sourceOutMs: number;
      reason?: CutReason;
      enabled?: boolean;
      payload?: unknown;
      label?: string;
    },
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
        payload: input.payload ?? { origin: 'manual' },
      });
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, input.label ?? 'corte manual');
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
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, patch.enabled === undefined ? 'editar corte' : 'activar/desactivar');
    })();

    return this.detail(id);
  }

  deleteCut(id: string, cutId: string): ProjectDetail {
    this.requireCut(id, cutId);
    this.deps.db.transaction(() => {
      this.deps.cuts.delete(cutId);
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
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
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, enabled ? 'activar cortes' : 'desactivar cortes');
    })();
    return this.detail(id);
  }

  silences(id: string): SilenceDetection[] {
    this.requireProject(id);
    return this.deps.silences.list(id);
  }

  /** Convierte una detección en cortes reales. Nada se aplica sin esta llamada. */
  applySilence(
    id: string,
    detectionId: string,
    rangeIndexes?: number[],
    label = `silencios: ${this.requireProject(id).silencePreset}`,
  ): ProjectDetail {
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
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, label);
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
      this.refreshOrphanFlagsForProject(id);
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
    input: { wordIndexes?: number[]; label?: string },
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
        this.refreshOrphanFlagsForProject(id);
        this.snapshot(id, input.label ?? `muletillas: ${ranges.length}`);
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

    const { cuts: entries, overlays: overlayEntries } = parseSnapshot(snapshotJson);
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
      this.deps.overlays.deleteByProject(id);
      for (const entry of overlayEntries) {
        const mediaExists =
          entry.mediaId !== null && entry.kind !== 'annotation'
            ? this.deps.media.byId(entry.mediaId) !== null
            : false;
        this.deps.overlays.insert({
          id: entry.id,
          projectId: id,
          kind: entry.kind,
          mediaId: entry.kind === 'annotation' ? null : mediaExists ? entry.mediaId : null,
          label: entry.label ?? null,
          anchorKind: entry.anchorKind,
          wordStartIdx: entry.anchorKind === 'words' ? (entry.wordStartIdx ?? null) : null,
          wordEndIdx: entry.anchorKind === 'words' ? (entry.wordEndIdx ?? null) : null,
          sourceStartMs: entry.sourceStartMs,
          sourceEndMs: entry.sourceEndMs,
          configJson: JSON.stringify(entry.config ?? {}),
        });
      }
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, `restaurar ${versionId.slice(0, 8)}`);
    })();

    this.deps.logger.info({ projectId: id, versionId }, 'EDL restaurada');
    return this.detail(id);
  }

  // --- Internos -------------------------------------------------------------

  private snapshot(projectId: string, label: string): ProjectVersion {
    const cuts = this.deps.cuts.list(projectId);
    const overlays = this.deps.overlays.list(projectId);
    const parent = this.deps.versions.latest(projectId);
    const version = this.deps.versions.insert({
      id: randomUUID(),
      projectId,
      parentId: parent?.id ?? null,
      snapshotJson: toSnapshot(cuts, overlays),
      label,
    });
    this.deps.versions.prune(projectId, 100);
    return version;
  }

  // --- Overlays y anotaciones (F4b) ----------------------------------------

  overlays(id: string): OverlayRecord[] {
    return this.detail(id).overlays;
  }

  createOverlay(id: string, bodyInput: unknown): ProjectDetail {
    const body = CreateOverlayBodySchema.parse(bodyInput);
    const project = this.requireProject(id);
    const video = this.deps.videos.byId(project.videoId);
    if (!video?.durationMs) throw new HttpError(422, 'El vídeo no tiene duración conocida.');
    const duration = video.durationMs;

    let mediaId: string | null = null;
    if (body.kind === 'annotation') {
      if ('mediaId' in body) throw new HttpError(400, 'Una anotación no usa medio.');
    } else {
      const media = this.deps.media.byId(body.mediaId);
      if (!media) throw new HttpError(404, 'Medio no encontrado.');
      if (media.kind !== body.kind) {
        throw new HttpError(400, 'El medio no coincide con el tipo de overlay.');
      }
      mediaId = media.id;
    }

    const anchor = this.resolveOverlayAnchor(project.videoId, duration, body.anchor);
    const config =
      body.kind === 'annotation'
        ? AnnotationConfigSchema.parse(body.config)
        : MediaOverlayConfigSchema.parse(body.config);

    this.deps.db.transaction(() => {
      this.deps.overlays.insert({
        id: randomUUID(),
        projectId: id,
        kind: body.kind,
        mediaId,
        label: body.label?.trim() || null,
        anchorKind: anchor.anchorKind,
        wordStartIdx: anchor.wordStartIdx,
        wordEndIdx: anchor.wordEndIdx,
        sourceStartMs: anchor.sourceStartMs,
        sourceEndMs: anchor.sourceEndMs,
        configJson: JSON.stringify(config),
      });
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, `overlay: ${body.kind}`);
    })();

    this.deps.logger.info({ projectId: id, kind: body.kind }, 'overlay añadido');
    return this.detail(id);
  }

  updateOverlay(id: string, overlayId: string, patchInput: unknown): ProjectDetail {
    const patch = UpdateOverlayBodySchema.parse(patchInput);
    const project = this.requireProject(id);
    const video = this.deps.videos.byId(project.videoId);
    if (!video?.durationMs) throw new HttpError(422, 'El vídeo no tiene duración conocida.');
    const duration = video.durationMs;
    const row = this.deps.overlays.byId(overlayId);
    if (!row || row.projectId !== id) throw new HttpError(404, 'Overlay no encontrado.');

    let mediaId = row.mediaId;
    if (patch.mediaId !== undefined) {
      if (row.kind === 'annotation') throw new HttpError(400, 'Una anotación no usa medio.');
      const media = this.deps.media.byId(patch.mediaId);
      if (!media) throw new HttpError(404, 'Medio no encontrado.');
      if (media.kind !== row.kind) {
        throw new HttpError(400, 'El medio no coincide con el tipo de overlay.');
      }
      mediaId = media.id;
    }

    let anchor = {
      anchorKind: row.anchorKind,
      wordStartIdx: row.wordStartIdx,
      wordEndIdx: row.wordEndIdx,
      sourceStartMs: row.sourceStartMs,
      sourceEndMs: row.sourceEndMs,
    };
    if (patch.anchor) {
      anchor = this.resolveOverlayAnchor(project.videoId, duration, patch.anchor);
    }

    let configJson = row.configJson;
    if (patch.config) {
      const parsed =
        row.kind === 'annotation'
          ? AnnotationConfigSchema.parse(patch.config)
          : MediaOverlayConfigSchema.parse(patch.config);
      configJson = JSON.stringify(parsed);
    }
    const label = patch.label === undefined ? row.label : patch.label?.trim() || null;

    this.deps.db.transaction(() => {
      this.deps.overlays.update(overlayId, {
        mediaId,
        label,
        anchorKind: anchor.anchorKind,
        wordStartIdx: anchor.wordStartIdx,
        wordEndIdx: anchor.wordEndIdx,
        sourceStartMs: anchor.sourceStartMs,
        sourceEndMs: anchor.sourceEndMs,
        configJson,
      });
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, 'editar overlay');
    })();

    return this.detail(id);
  }

  deleteOverlay(id: string, overlayId: string): ProjectDetail {
    this.requireProject(id);
    const row = this.deps.overlays.byId(overlayId);
    if (!row || row.projectId !== id) throw new HttpError(404, 'Overlay no encontrado.');
    this.deps.db.transaction(() => {
      this.deps.overlays.delete(overlayId);
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, 'borrar overlay');
    })();
    return this.detail(id);
  }

  /** Aplica en bloque cortes sugeridos por IA (una sola versión). */
  addSuggestedCuts(id: string, cuts: readonly SuggestedCut[], suggestionId: string): ProjectDetail {
    this.requireProject(id);
    if (!cuts.length) throw new HttpError(400, 'No hay cortes seleccionados.');
    const duration = this.durationOf(id);
    for (const cut of cuts) {
      this.validateRange(duration, cut.sourceInMs, cut.sourceOutMs);
    }
    this.deps.db.transaction(() => {
      this.deps.cuts.insertMany(
        cuts.map((cut) => ({
          id: randomUUID(),
          projectId: id,
          sourceInMs: cut.sourceInMs,
          sourceOutMs: cut.sourceOutMs,
          enabled: true,
          reason: 'manual' as const,
          payload: {
            origin: 'ai_suggestion',
            suggestionId,
            title: cut.title,
            reason: cut.reason,
            confidence: cut.confidence,
          },
        })),
      );
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(id, `sugerencia IA: ${cuts.length} corte${cuts.length === 1 ? '' : 's'}`);
    })();
    this.deps.logger.info({ projectId: id, cuts: cuts.length, suggestionId }, 'cortes sugeridos aplicados');
    return this.detail(id);
  }

  /** Aplica en bloque overlays/anotaciones sugeridos por IA (una sola versión). */
  addSuggestedOverlays(
    id: string,
    overlays: readonly SuggestedOverlay[],
    suggestionId: string,
  ): ProjectDetail {
    const project = this.requireProject(id);
    if (!overlays.length) throw new HttpError(400, 'No hay overlays seleccionados.');
    const video = this.deps.videos.byId(project.videoId);
    if (!video?.durationMs) throw new HttpError(422, 'El vídeo no tiene duración conocida.');
    const duration = video.durationMs;

    const prepared = overlays.map((overlay) => {
      let mediaId: string | null = null;
      let config: MediaOverlayConfig | AnnotationConfig;
      if (overlay.kind === 'annotation') {
        config = AnnotationConfigSchema.parse(overlay.config);
      } else {
        const media = this.deps.media.byId(overlay.mediaId);
        if (!media) throw new HttpError(404, `Medio no encontrado: ${overlay.mediaId}.`);
        if (media.kind !== overlay.kind) {
          throw new HttpError(400, 'El medio no coincide con el tipo de overlay sugerido.');
        }
        mediaId = media.id;
        config = MediaOverlayConfigSchema.parse(overlay.config);
      }
      const anchor = this.resolveOverlayAnchor(project.videoId, duration, {
        anchorKind: 'time',
        sourceStartMs: overlay.startMs,
        sourceEndMs: overlay.endMs,
      });
      return {
        kind: overlay.kind,
        mediaId,
        label: overlay.label?.trim() || null,
        anchor,
        config,
      };
    });

    this.deps.db.transaction(() => {
      for (const item of prepared) {
        this.deps.overlays.insert({
          id: randomUUID(),
          projectId: id,
          kind: item.kind,
          mediaId: item.mediaId,
          label: item.label,
          anchorKind: item.anchor.anchorKind,
          wordStartIdx: item.anchor.wordStartIdx,
          wordEndIdx: item.anchor.wordEndIdx,
          sourceStartMs: item.anchor.sourceStartMs,
          sourceEndMs: item.anchor.sourceEndMs,
          configJson: JSON.stringify(item.config),
        });
      }
      this.deps.projects.touch(id);
      this.refreshOrphanFlagsForProject(id);
      this.snapshot(
        id,
        `sugerencia IA: ${prepared.length} overlay${prepared.length === 1 ? '' : 's'}`,
      );
    })();
    this.deps.logger.info(
      { projectId: id, overlays: prepared.length, suggestionId },
      'overlays sugeridos aplicados',
    );
    return this.detail(id);
  }

  /** Tras guardar una transcripción, refresca anclas de palabras huérfanas. */
  refreshOverlaysForVideo(videoId: string): void {
    const project = this.deps.projects.byVideo(videoId);
    if (!project) return;
    this.deps.db.transaction(() => {
      this.refreshOrphanFlagsForProject(project.id);
    })();
  }

  private resolveOverlayAnchor(
    videoId: string,
    duration: number,
    anchor: OverlayAnchorInput,
  ): {
    anchorKind: 'words' | 'time';
    wordStartIdx: number | null;
    wordEndIdx: number | null;
    sourceStartMs: number;
    sourceEndMs: number;
  } {
    if (anchor.anchorKind === 'time') {
      if (anchor.sourceEndMs > duration) {
        throw new HttpError(
          400,
          `El overlay termina fuera del vídeo (${anchor.sourceEndMs} ms > ${duration} ms).`,
        );
      }
      if (anchor.sourceEndMs - anchor.sourceStartMs < MIN_OVERLAY_MS) {
        throw new HttpError(
          400,
          `Un overlay de menos de ${MIN_OVERLAY_MS} ms no se vería.`,
        );
      }
      return {
        anchorKind: 'time',
        wordStartIdx: null,
        wordEndIdx: null,
        sourceStartMs: anchor.sourceStartMs,
        sourceEndMs: anchor.sourceEndMs,
      };
    }

    const header = this.deps.transcripts.byVideo(videoId);
    if (!header) {
      throw new HttpError(422, 'Transcribe el vídeo para anclar el overlay a palabras.');
    }
    const words = this.deps.transcripts.words(videoId);
    const startWord = words.find((word) => word.idx === anchor.wordStartIdx);
    const endWord = words.find((word) => word.idx === anchor.wordEndIdx);
    if (!startWord || !endWord) {
      throw new HttpError(400, 'Las palabras del ancla no existen en la transcripción.');
    }
    if (anchor.wordEndIdx < anchor.wordStartIdx) {
      throw new HttpError(400, 'La palabra final no puede ser anterior a la inicial.');
    }
    const sourceStartMs = startWord.startMs;
    const sourceEndMs = Math.min(endWord.endMs, duration);
    if (sourceEndMs <= sourceStartMs) {
      throw new HttpError(400, 'El rango de palabras del ancla está vacío.');
    }
    return {
      anchorKind: 'words',
      wordStartIdx: anchor.wordStartIdx,
      wordEndIdx: anchor.wordEndIdx,
      sourceStartMs,
      sourceEndMs,
    };
  }

  private resolvedOverlays(
    projectId: string,
    videoId: string,
    cuts: readonly EdlCutRecord[],
    timeline: Timeline,
    durationMs: number,
  ): OverlayRecord[] {
    const rows = this.deps.overlays.list(projectId);
    if (!rows.length) return [];
    const edlCuts: EdlCut[] = cuts.map((cut) => ({
      id: cut.id,
      sourceInMs: cut.sourceInMs,
      sourceOutMs: cut.sourceOutMs,
      enabled: cut.enabled,
      reason: cut.reason,
    }));
    const words = rows.some((row) => row.anchorKind === 'words')
      ? this.deps.transcripts.byVideo(videoId)
        ? this.deps.transcripts.words(videoId)
        : undefined
      : undefined;
    const availableMedia = this.availableMediaIds(rows);
    const mediaById = new Map<string, ReturnType<MediaRepo['byId']>>();
    for (const row of rows) {
      if (row.mediaId && !mediaById.has(row.mediaId)) {
        mediaById.set(row.mediaId, this.deps.media.byId(row.mediaId));
      }
    }

    return rows.map((row): OverlayRecord => {
      const state = computeOverlayState(
        {
          anchorKind: row.anchorKind,
          wordStartIdx: row.wordStartIdx,
          wordEndIdx: row.wordEndIdx,
          sourceStartMs: row.sourceStartMs,
          sourceEndMs: row.sourceEndMs,
          kind: row.kind,
          mediaId: row.mediaId,
        },
        {
          timeline,
          cuts: edlCuts,
          sourceDurationMs: durationMs,
          words,
          mediaIds: availableMedia,
        },
      );
      const parsedConfig = JSON.parse(row.configJson) as unknown;
      const config =
        row.kind === 'annotation'
          ? AnnotationConfigSchema.parse(parsedConfig)
          : MediaOverlayConfigSchema.parse(parsedConfig);
      return {
        id: row.id,
        projectId: row.projectId,
        kind: row.kind,
        mediaId: row.mediaId,
        media: (row.mediaId ? mediaById.get(row.mediaId) : null) ?? null,
        label: row.label,
        anchorKind: row.anchorKind,
        wordStartIdx: row.wordStartIdx,
        wordEndIdx: row.wordEndIdx,
        sourceStartMs: state.sourceStartMs,
        sourceEndMs: state.sourceEndMs,
        config,
        orphaned: state.orphaned,
        orphanReason: state.orphanReason,
        outputWindow: state.outputWindow,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  private refreshOrphanFlagsForProject(projectId: string): void {
    const project = this.deps.projects.byId(projectId);
    if (!project) return;
    const video = this.deps.videos.byId(project.videoId);
    const rows = this.deps.overlays.list(projectId);
    if (!video?.durationMs || !rows.length) return;
    const duration = video.durationMs;
    const cuts = this.deps.cuts.list(projectId);
    const timeline = toTimeline(cuts, duration);
    const edlCuts: EdlCut[] = cuts.map((cut) => ({
      id: cut.id,
      sourceInMs: cut.sourceInMs,
      sourceOutMs: cut.sourceOutMs,
      enabled: cut.enabled,
      reason: cut.reason,
    }));
    const words = rows.some((row) => row.anchorKind === 'words')
      ? this.deps.transcripts.byVideo(project.videoId)
        ? this.deps.transcripts.words(project.videoId)
        : undefined
      : undefined;
    const availableMedia = this.availableMediaIds(rows);
    for (const row of rows) {
      const state = computeOverlayState(
        {
          anchorKind: row.anchorKind,
          wordStartIdx: row.wordStartIdx,
          wordEndIdx: row.wordEndIdx,
          sourceStartMs: row.sourceStartMs,
          sourceEndMs: row.sourceEndMs,
          kind: row.kind,
          mediaId: row.mediaId,
        },
        {
          timeline,
          cuts: edlCuts,
          sourceDurationMs: duration,
          words,
          mediaIds: availableMedia,
        },
      );
      if (row.orphaned !== state.orphaned || row.orphanReason !== state.orphanReason) {
        this.deps.overlays.update(row.id, {
          orphaned: state.orphaned,
          orphanReason: state.orphanReason,
        });
      }
    }
  }

  private availableMediaIds(rows: readonly OverlayRowRecord[]): Set<string> {
    const ids = new Set<string>();
    for (const row of rows) {
      if (row.mediaId && this.deps.media.byId(row.mediaId)) ids.add(row.mediaId);
    }
    return ids;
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