import {
  HardwareStateSchema,
  VideoListSchema,
  VideoSchema,
  JobListSchema,
  type HardwareState,
  type Job,
  type LaneConfig,
  type Video,
} from '@videostudio/shared';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    let details: Record<string, unknown> = {};
    try {
      const body = (await response.json()) as { error?: string } & Record<string, unknown>;
      message = body.error ?? message;
      details = body;
    } catch {
      // respuesta sin JSON
    }
    const error = new Error(message) as Error & { details?: Record<string, unknown> };
    error.details = details;
    throw error;
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function getHardware(): Promise<HardwareState> {
  return HardwareStateSchema.parse(await request('/hardware'));
}

export async function probeHardware(): Promise<{ status: string }> {
  return request('/hardware/probe', { method: 'POST' });
}

export async function updateLanes(lanes: LaneConfig[]): Promise<LaneConfig[]> {
  const body = await request<{ lanes: LaneConfig[] }>('/hardware/lanes', {
    method: 'PATCH',
    body: JSON.stringify({ lanes }),
  });
  return body.lanes;
}

export async function getVideos(page = 1, pageSize = 60): Promise<{
  data: Video[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return VideoListSchema.parse(await request(`/videos?${query.toString()}`));
}

export async function getVideo(id: string): Promise<Video> {
  return VideoSchema.parse(await request(`/videos/${encodeURIComponent(id)}`));
}

export async function prepareVideo(id: string): Promise<{ jobId: string; status: string }> {
  return request(`/videos/${encodeURIComponent(id)}/prepare`, { method: 'POST' });
}

export async function deleteVideo(id: string, purgeOriginal = false): Promise<{ deleted: boolean }> {
  return request(`/videos/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: JSON.stringify({ confirm: true, purgeOriginal }),
  });
}

export async function getJobs(): Promise<{ data: Job[]; total: number }> {
  return JobListSchema.parse(await request('/jobs?pageSize=20'));
}

export async function cancelJob(id: string): Promise<{ status: string }> {
  return request(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

/** Subida con progreso real: `fetch` no expone upload.onprogress. */
export function uploadVideo(file: File, onProgress: (percent: number) => void): Promise<Video> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/videos');
    xhr.responseType = 'json';

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };

    xhr.onload = () => {
      const body = xhr.response as (Video & { error?: string; videoId?: string }) | null;
      if (xhr.status === 201 && body) {
        try {
          resolve(VideoSchema.parse(body));
        } catch {
          reject(new Error('La API devolvió un vídeo con un formato inesperado.'));
        }
        return;
      }
      const error = new Error(body?.error ?? `HTTP ${xhr.status}`) as Error & { videoId?: string };
      error.videoId = body?.videoId;
      reject(error);
    };

    xhr.onerror = () => reject(new Error('Error de red durante la subida.'));
    xhr.onabort = () => reject(new Error('Subida cancelada.'));

    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

/** URL de un derivado: `proxies/<id>/x` → `/media/<id>/x`. */
export function derivativeUrl(path: string): string {
  return `/media/${path.replace(/^proxies\//, '')}`;
}

export function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '—';
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}