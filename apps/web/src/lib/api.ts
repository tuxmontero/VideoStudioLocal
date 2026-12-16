import {
  AIProviderListSchema,
  AIProviderSchema,
  AutoEditStateSchema,
  CreateExportResponseSchema,
  CreateRecordingResponseSchema,
  ExportListSchema,
  FinishRecordingResponseSchema,
  HardwareStateSchema,
  JobListSchema,
  JobSchema,
  MarkerListSchema,
  MarkerSchema,
  MediaAssetSchema,
  MediaListSchema,
  MusicUploadResponseSchema,
  OutputSettingsSchema,
  ProjectDetailSchema,
  ProviderModelsSchema,
  ProviderTestResultSchema,
  RunAutoEditResponseSchema,
  ScriptListSchema,
  ScriptSchema,
  SubtitleStyleRecordSchema,
  SuggestionAppliedResponseSchema,
  SuggestionListSchema,
  SuggestionSchema,
  WatchImportListSchema,
  WatchStateSchema,
  TranscriptSchema,
  VideoListSchema,
  VideoSchema,
  type AIProvider,
  type AdvancedOutputSettings,
  type AudioSettings,
  type AutoEditConfig,
  type CreateOverlayBody,
  type CreateProviderBody,
  type CreateSuggestionBody,
  type ExportRecord,
  type FinishRecordingBody,
  type FinishRecordingResponse,
  type HardwareState,
  type Job,
  type LaneConfig,
  type Marker,
  type MediaAsset,
  type OutputSettings,
  type ProjectDetail,
  type ProjectSummary,
  type ProjectVersion,
  type ProviderTestResult,
  type Script,
  type SilenceDetection,
  type SilencePreset,
  type StreamChatBody,
  type SubtitleStyle,
  type SubtitleStyleRecord,
  type Suggestion,
  type Transcript,
  type UpdateOverlayBody,
  type UpdateProviderBody,
  type Video,
  type WatchImport,
  type WatchSettings,
  type WatchState,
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
    const error = new Error(message) as Error & {
      status?: number;
      details?: Record<string, unknown>;
    };
    error.status = response.status;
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

// --- Proyectos y EDL (F2) ---------------------------------------------------

export async function getProjects(): Promise<ProjectSummary[]> {
  const body = await request<{ data: ProjectSummary[] }>('/projects');
  return body.data;
}

export async function getProject(id: string): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(await request(`/projects/${encodeURIComponent(id)}`));
}

export async function createProject(videoId: string, name?: string): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request('/projects', {
      method: 'POST',
      body: JSON.stringify({ videoId, name }),
    }),
  );
}

export async function updateProject(
  id: string,
  patch: { name?: string; silencePreset?: SilencePreset },
): Promise<void> {
  await request(`/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteProject(id: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function addCut(
  projectId: string,
  body: { sourceInMs: number; sourceOutMs: number },
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/cuts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

export async function updateCut(
  projectId: string,
  cutId: string,
  patch: { sourceInMs?: number; sourceOutMs?: number; enabled?: boolean },
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/cuts/${encodeURIComponent(cutId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  );
}

export async function deleteCut(projectId: string, cutId: string): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/cuts/${encodeURIComponent(cutId)}`, {
      method: 'DELETE',
    }),
  );
}

export async function bulkToggleCuts(
  projectId: string,
  ids: string[],
  enabled: boolean,
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/cuts/bulk`, {
      method: 'POST',
      body: JSON.stringify({ ids, enabled }),
    }),
  );
}

export async function getSilences(projectId: string): Promise<SilenceDetection[]> {
  const body = await request<{ data: SilenceDetection[] }>(
    `/projects/${encodeURIComponent(projectId)}/silences`,
  );
  return body.data;
}

export async function detectSilences(
  projectId: string,
  preset?: SilencePreset,
  noiseDb?: number,
): Promise<{ jobId: string; status: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/silences/detect`, {
    method: 'POST',
    body: JSON.stringify({ preset, noiseDb }),
  });
}

export async function applySilence(
  projectId: string,
  detectionId: string,
  rangeIndexes?: number[],
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/silences/${encodeURIComponent(detectionId)}/apply`,
      { method: 'POST', body: JSON.stringify({ rangeIndexes }) },
    ),
  );
}

export async function getVersions(projectId: string): Promise<ProjectVersion[]> {
  const body = await request<{ data: ProjectVersion[] }>(
    `/projects/${encodeURIComponent(projectId)}/versions`,
  );
  return body.data;
}

export async function restoreVersion(projectId: string, versionId: string): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST' },
    ),
  );
}

export async function getJob(id: string): Promise<Job> {
  return JobSchema.parse(await request(`/jobs/${encodeURIComponent(id)}`));
}

export async function pauseJob(id: string): Promise<{ status: string }> {
  return request(`/jobs/${encodeURIComponent(id)}/pause`, { method: 'POST' });
}

// --- Transcripción (F3) -----------------------------------------------------

export async function transcribeVideo(
  videoId: string,
  language: 'es' | 'auto' = 'es',
): Promise<{ jobId: string; status: string }> {
  return request(`/videos/${encodeURIComponent(videoId)}/transcribe`, {
    method: 'POST',
    body: JSON.stringify({ language }),
  });
}

/** Transcripción del vídeo, o `null` si todavía no existe (404). */
export async function getTranscript(videoId: string): Promise<Transcript | null> {
  try {
    return TranscriptSchema.parse(await request(`/videos/${encodeURIComponent(videoId)}/transcript`));
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

export async function deleteTranscript(videoId: string): Promise<{ deleted: boolean }> {
  return request(`/videos/${encodeURIComponent(videoId)}/transcript`, { method: 'DELETE' });
}

/** Corrige el texto de una o varias palabras conservando sus timestamps. */
export async function updateTranscriptWords(
  videoId: string,
  words: Array<{ idx: number; word: string }>,
): Promise<Transcript> {
  return TranscriptSchema.parse(
    await request(`/videos/${encodeURIComponent(videoId)}/transcript`, {
      method: 'PATCH',
      body: JSON.stringify({ words }),
    }),
  );
}

export async function cutFromText(
  projectId: string,
  body: { startIndex: number; endIndex: number; paddingMs?: number },
): Promise<{ project: ProjectDetail; created: number; skipped: number }> {
  const result = await request<{ project: ProjectDetail; created: number; skipped: number }>(
    `/projects/${encodeURIComponent(projectId)}/cuts/from-text`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return { ...result, project: ProjectDetailSchema.parse(result.project) };
}

export async function cutFromFillers(
  projectId: string,
  body: { wordIndexes?: number[] } = {},
): Promise<{ project: ProjectDetail; created: number; skipped: number }> {
  const result = await request<{ project: ProjectDetail; created: number; skipped: number }>(
    `/projects/${encodeURIComponent(projectId)}/cuts/from-fillers`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return { ...result, project: ProjectDetailSchema.parse(result.project) };
}

export async function resumeJob(id: string): Promise<{ status: string }> {
  return request(`/jobs/${encodeURIComponent(id)}/resume`, { method: 'POST' });
}

// --- Ajustes de salida, subtítulos, música y exports (F4) --------------------

export async function getOutputSettings(projectId: string): Promise<OutputSettings> {
  return OutputSettingsSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/output`),
  );
}

export async function updateOutputSettings(
  projectId: string,
  patch: {
    subtitlesEnabled?: boolean;
    subtitleStyle?: SubtitleStyle;
    audio?: AudioSettings;
    advanced?: AdvancedOutputSettings;
  },
): Promise<OutputSettings> {
  return OutputSettingsSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/output`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  );
}

export async function getSubtitleStyles(): Promise<SubtitleStyleRecord[]> {
  const body = await request<{ data: SubtitleStyleRecord[] }>('/subtitle-styles');
  return body.data;
}

export async function createSubtitleStyle(body: {
  name: string;
  style: SubtitleStyle;
}): Promise<SubtitleStyleRecord> {
  return SubtitleStyleRecordSchema.parse(
    await request('/subtitle-styles', { method: 'POST', body: JSON.stringify(body) }),
  );
}

export async function deleteSubtitleStyle(id: string): Promise<void> {
  await request(`/subtitle-styles/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function uploadMusic(
  projectId: string,
  file: File,
): Promise<{ settings: OutputSettings; project: ProjectDetail }> {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/audio/music`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      message = body.error ?? message;
    } catch {
      // sin JSON
    }
    throw new Error(message);
  }
  return MusicUploadResponseSchema.parse(await response.json());
}

export async function deleteMusic(projectId: string): Promise<OutputSettings> {
  return OutputSettingsSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/audio/music`, {
      method: 'DELETE',
    }),
  );
}

export async function createExport(
  projectId: string,
): Promise<{ exportId: string; jobId: string; status: string }> {
  return CreateExportResponseSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/exports`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  );
}

export async function getExports(projectId: string): Promise<ExportRecord[]> {
  const body = ExportListSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/exports`),
  );
  return body.data;
}

export async function deleteExport(id: string): Promise<void> {
  await request(`/exports/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// --- Biblioteca de medios y overlays (F4b) ----------------------------------

export async function getMediaAssets(
  page = 1,
  pageSize = 100,
  kind?: 'image' | 'video',
): Promise<{ data: MediaAsset[]; total: number }> {
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (kind) query.set('kind', kind);
  const body = MediaListSchema.parse(await request(`/media?${query.toString()}`));
  return { data: body.data, total: body.total };
}

export async function uploadMediaAsset(file: File): Promise<MediaAsset> {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch('/api/media', { method: 'POST', body: form });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    let details: Record<string, unknown> = {};
    try {
      const body = (await response.json()) as { error?: string } & Record<string, unknown>;
      message = body.error ?? message;
      details = body;
    } catch {
      // sin JSON
    }
    const error = new Error(message) as Error & { details?: Record<string, unknown> };
    error.details = details;
    throw error;
  }
  return MediaAssetSchema.parse(await response.json());
}

export async function deleteMediaAsset(id: string): Promise<void> {
  await request(`/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function createOverlay(
  projectId: string,
  body: CreateOverlayBody,
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/overlays`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

export async function updateOverlay(
  projectId: string,
  overlayId: string,
  body: UpdateOverlayBody,
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/overlays/${encodeURIComponent(overlayId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  );
}

export async function deleteOverlay(projectId: string, overlayId: string): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/overlays/${encodeURIComponent(overlayId)}`,
      { method: 'DELETE' },
    ),
  );
}

// --- Grabación, marcadores y guiones (F5) ------------------------------------

export async function createRecordingSession(): Promise<{
  id: string;
  maxBytes: number;
  chunkBytesMax: number;
}> {
  return CreateRecordingResponseSchema.parse(
    await request('/recordings', { method: 'POST', body: JSON.stringify({}) }),
  );
}

export async function uploadRecordingChunk(
  sessionId: string,
  chunk: Blob,
): Promise<{ received: number; totalBytes: number }> {
  const form = new FormData();
  form.append('file', chunk, 'chunk.webm');
  const response = await fetch(`/api/recordings/${encodeURIComponent(sessionId)}/chunks`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      message = body.error ?? message;
    } catch {
      // sin JSON
    }
    throw new Error(message);
  }
  return (await response.json()) as { received: number; totalBytes: number };
}

export async function finishRecording(
  sessionId: string,
  body: FinishRecordingBody,
): Promise<FinishRecordingResponse> {
  return FinishRecordingResponseSchema.parse(
    await request(`/recordings/${encodeURIComponent(sessionId)}/finish`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

export async function cancelRecording(sessionId: string): Promise<void> {
  await request(`/recordings/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
}

export async function getMarkers(videoId: string): Promise<Marker[]> {
  const body = MarkerListSchema.parse(await request(`/videos/${encodeURIComponent(videoId)}/markers`));
  return body.data;
}

export async function createMarker(
  videoId: string,
  body: { kind?: Marker['kind']; timeMs: number; endMs?: number | null; note?: string | null },
): Promise<Marker> {
  return MarkerSchema.parse(
    await request(`/videos/${encodeURIComponent(videoId)}/markers`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

export async function updateMarker(
  id: string,
  patch: { kind?: Marker['kind']; timeMs?: number; endMs?: number | null; note?: string | null },
): Promise<Marker> {
  return MarkerSchema.parse(
    await request(`/markers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  );
}

export async function deleteMarker(id: string): Promise<void> {
  await request(`/markers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function cutFromMarker(
  projectId: string,
  markerId: string,
  body: { sourceInMs?: number; sourceOutMs?: number } = {},
): Promise<ProjectDetail> {
  return ProjectDetailSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/markers/${encodeURIComponent(markerId)}/cut`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  );
}

export async function getScripts(): Promise<Script[]> {
  const body = ScriptListSchema.parse(await request('/scripts'));
  return body.data;
}

export async function createScript(body: { title: string; body: string }): Promise<Script> {
  return ScriptSchema.parse(
    await request('/scripts', { method: 'POST', body: JSON.stringify(body) }),
  );
}

export async function updateScript(id: string, patch: { title?: string; body?: string }): Promise<Script> {
  return ScriptSchema.parse(
    await request(`/scripts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  );
}

export async function deleteScript(id: string): Promise<void> {
  await request(`/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// --- Proveedores de IA y sugerencias (F6) -----------------------------------

export async function getAIProviders(): Promise<AIProvider[]> {
  const body = await request<{ data: AIProvider[] }>('/ai/providers');
  return AIProviderListSchema.parse({ data: body.data, total: body.data.length }).data;
}

export async function createAIProvider(body: CreateProviderBody): Promise<AIProvider> {
  return AIProviderSchema.parse(await request('/ai/providers', { method: 'POST', body: JSON.stringify(body) }));
}

export async function updateAIProvider(id: string, body: UpdateProviderBody): Promise<AIProvider> {
  return AIProviderSchema.parse(
    await request(`/ai/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  );
}

export async function deleteAIProvider(id: string): Promise<void> {
  await request(`/ai/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function testAIProvider(id: string): Promise<ProviderTestResult> {
  return ProviderTestResultSchema.parse(
    await request(`/ai/providers/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  );
}

export async function getAIProviderModels(id: string): Promise<string[]> {
  const body = await request<{ models: string[] }>(`/ai/providers/${encodeURIComponent(id)}/models`);
  return ProviderModelsSchema.parse(body).models;
}

export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; usage?: { promptTokens?: number; completionTokens?: number } | null }
  | { type: 'error'; error: string };

export async function streamAIChat(
  providerId: string,
  body: StreamChatBody,
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(`/api/ai/providers/${encodeURIComponent(providerId)}/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    let details: Record<string, unknown> = {};
    try {
      const payload = (await response.json()) as { error?: string } & Record<string, unknown>;
      message = payload.error ?? message;
      details = payload;
    } catch {
      // sin JSON
    }
    const error = new Error(message) as Error & { status?: number; details?: Record<string, unknown> };
    error.status = response.status;
    error.details = details;
    throw error;
  }
  if (!response.body) throw new Error('La API no devolvió stream SSE.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        const event = JSON.parse(raw) as ChatStreamEvent;
        onEvent(event);
      } catch {
        // línea no JSON: se ignora
      }
    }
  }
}

export async function getSuggestions(projectId: string): Promise<Suggestion[]> {
  const body = SuggestionListSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/suggestions`),
  );
  return body.data;
}

export async function createSuggestion(
  projectId: string,
  body: CreateSuggestionBody,
): Promise<Suggestion> {
  return SuggestionSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/suggestions`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

export async function applySuggestion(
  projectId: string,
  suggestionId: string,
  body: { indexes?: number[] } = {},
): Promise<{ suggestion: Suggestion; project?: ProjectDetail }> {
  return SuggestionAppliedResponseSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/suggestions/${encodeURIComponent(suggestionId)}/apply`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  ) as { suggestion: Suggestion; project?: ProjectDetail };
}

export async function rejectSuggestion(projectId: string, suggestionId: string): Promise<Suggestion> {
  return SuggestionSchema.parse(
    await request(
      `/projects/${encodeURIComponent(projectId)}/suggestions/${encodeURIComponent(suggestionId)}/reject`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  );
}

export async function deleteSuggestion(projectId: string, suggestionId: string): Promise<void> {
  await request(
    `/projects/${encodeURIComponent(projectId)}/suggestions/${encodeURIComponent(suggestionId)}`,
    { method: 'DELETE' },
  );
}

// --- Automatizaciones y composición avanzada (F7) ----------------------------

export async function getAutomationConfig(projectId: string): Promise<AutoEditConfig> {
  return AutoEditStateSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/automation`),
  ).config;
}

export async function updateAutomationConfig(
  projectId: string,
  config: AutoEditConfig,
): Promise<AutoEditConfig> {
  return AutoEditStateSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/automation`, {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  ).config;
}

export async function runAutoEdit(projectId: string): Promise<{ jobId: string }> {
  return RunAutoEditResponseSchema.parse(
    await request(`/projects/${encodeURIComponent(projectId)}/automation/run`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  );
}

export async function getWatchState(): Promise<WatchState> {
  return WatchStateSchema.parse(await request('/watch'));
}

export async function updateWatchSettings(settings: WatchSettings): Promise<WatchState> {
  return WatchStateSchema.parse(
    await request('/watch', { method: 'PUT', body: JSON.stringify(settings) }),
  );
}

export async function getWatchImports(): Promise<WatchImport[]> {
  const body = WatchImportListSchema.parse(await request('/watch/imports'));
  return body.data;
}
