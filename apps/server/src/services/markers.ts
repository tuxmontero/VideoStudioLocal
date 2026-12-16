import { randomUUID } from 'node:crypto';
import type {
  CreateMarkerBody,
  CutFromMarkerBody,
  Marker,
  ProjectDetail,
  UpdateMarkerBody,
} from '@videostudio/shared';
import type { MarkersRepo } from '../db/markers.js';
import type { VideosRepo } from '../db/videos.js';
import { HttpError } from '../http-error.js';
import type { ProjectService } from './projects.js';

interface MarkersDeps {
  markers: MarkersRepo;
  videos: VideosRepo;
  projects: ProjectService;
}

/** Marcadores (notas y tomas falsas) y su conversión en cortes retake. */
export class MarkersService {
  constructor(private readonly deps: MarkersDeps) {}

  listByVideo(videoId: string): Marker[] {
    if (!this.deps.videos.byId(videoId)) throw new HttpError(404, 'Vídeo no encontrado.');
    return this.deps.markers.listByVideo(videoId);
  }

  byId(id: string): Marker {
    const marker = this.deps.markers.byId(id);
    if (!marker) throw new HttpError(404, 'Marcador no encontrado.');
    return marker;
  }

  create(videoId: string, body: CreateMarkerBody): Marker {
    const video = this.deps.videos.byId(videoId);
    if (!video) throw new HttpError(404, 'Vídeo no encontrado.');
    const endMs = body.endMs ?? null;
    this.validateTimes(video.id, body.timeMs, endMs);
    return this.deps.markers.insert({
      id: randomUUID(),
      videoId,
      kind: body.kind,
      timeMs: body.timeMs,
      endMs,
      note: body.note?.trim() ? body.note.trim() : null,
    });
  }

  update(markerId: string, patch: UpdateMarkerBody): Marker {
    const existing = this.byId(markerId);
    const timeMs = patch.timeMs ?? existing.timeMs;
    const endMs = patch.endMs === undefined ? existing.endMs : patch.endMs;
    this.validateTimes(existing.videoId, timeMs, endMs);
    this.deps.markers.update(markerId, {
      kind: patch.kind,
      timeMs,
      endMs,
      note: patch.note === undefined ? undefined : patch.note?.trim() ? patch.note.trim() : null,
    });
    return this.byId(markerId);
  }

  remove(markerId: string): void {
    this.byId(markerId);
    this.deps.markers.delete(markerId);
  }

  cutFromMarker(projectId: string, markerId: string, body: CutFromMarkerBody): ProjectDetail {
    const project = this.deps.projects.detail(projectId);
    const marker = this.byId(markerId);
    if (marker.videoId !== project.videoId) {
      throw new HttpError(404, 'El marcador no pertenece al vídeo de este proyecto.');
    }
    const sourceInMs = body.sourceInMs ?? marker.timeMs;
    const sourceOutMs = body.sourceOutMs ?? marker.endMs;
    if (sourceOutMs === null || sourceOutMs === undefined) {
      throw new HttpError(
        400,
        'El marcador es puntual; indica un rango (sourceOutMs) para convertirlo en corte.',
      );
    }
    return this.deps.projects.addCut(projectId, {
      sourceInMs,
      sourceOutMs,
      reason: 'retake',
      payload: { markerId: marker.id, markerKind: marker.kind },
      label: 'toma marcada',
    });
  }

  private validateTimes(videoId: string, timeMs: number, endMs: number | null): void {
    const video = this.deps.videos.byId(videoId);
    if (!video?.durationMs) throw new HttpError(422, 'El vídeo no tiene duración conocida.');
    const duration = video.durationMs;
    if (timeMs > duration) {
      throw new HttpError(400, `El marcador cae fuera del vídeo (${timeMs} ms > ${duration} ms).`);
    }
    if (endMs !== null) {
      if (endMs <= timeMs) throw new HttpError(400, 'El final del marcador debe ser posterior al inicio.');
      if (endMs > duration) {
        throw new HttpError(400, `El marcador termina fuera del vídeo (${endMs} ms > ${duration} ms).`);
      }
    }
  }
}
