import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Loader2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { MonologuePlayer, type PlayerRef } from '@videostudio/remotion';
import {
  DEFAULT_ADVANCED_OUTPUT_SETTINGS,
  DEFAULT_SUBTITLE_STYLE,
  buildExportProps,
  type EdlCutRecord,
  type Job,
  type Marker,
  type ProjectDetail,
  type SilencePreset,
} from '@videostudio/shared';
import { AutoEditPanel } from '@/components/auto-edit-panel';
import { ExportPanel } from '@/components/export-panel';
import { MarkersPanel } from '@/components/markers-panel';
import { OverlayPanel } from '@/components/overlay-panel';
import { SuggestionsPanel } from '@/components/suggestions-panel';
import { TranscriptPanel } from '@/components/transcript-panel';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StepBadge } from '@/components/ui/step-badge';
import {
  addCut,
  applySilence,
  deleteCut,
  deleteProject,
  derivativeUrl,
  detectSilences,
  formatDuration,
  getJob,
  getMarkers,
  getMediaAssets,
  getOutputSettings,
  getProject,
  getSilences,
  getTranscript,
  getVersions,
  restoreVersion,
  updateCut,
  updateProject,
} from '@/lib/api';

const PRESETS: Array<{ value: SilencePreset; label: string; hint: string; noiseDb: number }> = [
  { value: 'soft', label: 'Suave', hint: 'Corta solo silencios largos (−40 dB, 0,7 s)', noiseDb: -40 },
  { value: 'normal', label: 'Normal', hint: 'Equilibrado (−35 dB, 0,45 s)', noiseDb: -35 },
  { value: 'aggressive', label: 'Agresivo', hint: 'Recorta pausas cortas (−30 dB, 0,3 s)', noiseDb: -30 },
];

const REASON_LABELS: Record<EdlCutRecord['reason'], string> = {
  silence: 'Silencio',
  filler: 'Muletilla',
  retake: 'Toma falsa',
  manual: 'Manual',
  text_selection: 'Texto',
};

/** Tiempo con décimas: en cortes de 120 ms los segundos enteros no bastan. */
function formatTime(ms: number): string {
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function Timeline({
  detail,
  markers,
  onSeek,
}: {
  detail: ProjectDetail;
  markers: readonly Marker[];
  onSeek: (sourceMs: number) => void;
}) {
  const duration = detail.video.durationMs ?? 0;
  const pct = (ms: number): number => (duration > 0 ? (ms / duration) * 100 : 0);

  return (
    <div className="relative h-14 w-full overflow-hidden rounded-md border border-border bg-muted">
      {detail.cuts
        .filter((cut) => cut.enabled)
        .map((cut) => (
          <div
            key={cut.id}
            title={`${REASON_LABELS[cut.reason]} · ${formatTime(cut.sourceInMs)} → ${formatTime(cut.sourceOutMs)}`}
            className="absolute inset-y-0 bg-fail/45"
            style={{
              left: `${pct(cut.sourceInMs)}%`,
              width: `${pct(cut.sourceOutMs - cut.sourceInMs)}%`,
            }}
          />
        ))}
      {detail.overlays
        .filter((overlay) => !overlay.orphaned)
        .map((overlay) => (
          <div
            key={`overlay-${overlay.id}`}
            title={`Overlay · ${formatTime(overlay.sourceStartMs)} → ${formatTime(overlay.sourceEndMs)}`}
            className="absolute top-0 h-2 bg-primary/80"
            style={{
              left: `${pct(overlay.sourceStartMs)}%`,
              width: `${pct(overlay.sourceEndMs - overlay.sourceStartMs)}%`,
            }}
          />
        ))}
      {markers.map((marker) => (
        <div
          key={`marker-${marker.id}`}
          title={`${marker.kind === 'retake' ? 'Toma falsa' : 'Nota'} · ${formatTime(marker.timeMs)}`}
          className={`absolute inset-y-0 z-10 w-0.5 ${
            marker.kind === 'retake' ? 'bg-warn' : 'bg-foreground/80'
          }`}
          style={{ left: `${pct(marker.timeMs)}%` }}
        />
      ))}
      {detail.timeline.segments.map((segment, index) => (
        <button
          key={`${segment.sourceInMs}-${index}`}
          type="button"
          onClick={() => onSeek(segment.sourceInMs)}
          title={`Conservado ${formatTime(segment.sourceInMs)} → ${formatTime(segment.sourceOutMs)}`}
          aria-label={`Saltar a ${formatTime(segment.sourceInMs)}`}
          className="absolute inset-y-0 cursor-pointer border-x border-ok/30 bg-ok/10 hover:bg-ok/25"
          style={{
            left: `${pct(segment.sourceInMs)}%`,
            width: `${pct(segment.sourceOutMs - segment.sourceInMs)}%`,
          }}
        />
      ))}
    </div>
  );
}

export default function ProjectEditor({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [inMs, setInMs] = useState(0);
  const [outMs, setOutMs] = useState(0);
  const [detectJobId, setDetectJobId] = useState<string | null>(null);
  const [thresholdDb, setThresholdDb] = useState('');
  const [selectedRanges, setSelectedRanges] = useState<number[]>([]);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'proxy' | 'final'>('proxy');
  const playerRef = useRef<PlayerRef>(null);

  const project = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => getProject(projectId),
    retry: 1,
  });
  const silences = useQuery({
    queryKey: ['silences', projectId],
    queryFn: () => getSilences(projectId),
    retry: 1,
  });
  const versions = useQuery({
    queryKey: ['versions', projectId],
    queryFn: () => getVersions(projectId),
    retry: 1,
  });
  const outputSettings = useQuery({
    queryKey: ['output', projectId],
    queryFn: () => getOutputSettings(projectId),
    retry: 1,
  });
  const videoId = project.data?.videoId;
  const transcript = useQuery({
    queryKey: ['transcript', videoId ?? ''],
    queryFn: () => getTranscript(videoId ?? ''),
    enabled: Boolean(videoId),
    retry: 1,
  });
  const mediaList = useQuery({
    queryKey: ['media'],
    queryFn: () => getMediaAssets(1, 200),
    retry: 1,
  });
  const markers = useQuery({
    queryKey: ['markers', videoId ?? ''],
    queryFn: () => getMarkers(videoId ?? ''),
    enabled: Boolean(videoId),
    retry: 1,
  });

  const detail = project.data;
  const duration = detail?.video.durationMs ?? 0;
  const proxy = detail?.video.derivatives.find((item) => item.kind === 'proxy') ?? null;
  const latestDetection = silences.data?.[0] ?? null;

  const detectJob = useQuery({
    queryKey: ['job', detectJobId],
    queryFn: () => getJob(detectJobId ?? ''),
    enabled: Boolean(detectJobId),
    refetchInterval: (query) => {
      const status = (query.state.data as Job | undefined)?.status;
      return status && ['done', 'error', 'cancelled', 'interrupted'].includes(status)
        ? false
        : 1000;
    },
    retry: 0,
  });

  const detectStatus = detectJob.data?.status ?? null;

  const applyDetail = useCallback(
    (next: ProjectDetail) => {
      queryClient.setQueryData(['project', projectId], next);
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['versions', projectId] });
    },
    [projectId, queryClient],
  );

  useEffect(() => {
    if (detectStatus === 'done') {
      void queryClient.invalidateQueries({ queryKey: ['silences', projectId] });
    }
  }, [detectStatus, projectId, queryClient]);

  // Un cambio de detección reinicia la selección: nada se hereda en silencio.
  useEffect(() => {
    setSelectedRanges(latestDetection?.ranges.map((_, index) => index) ?? []);
  }, [latestDetection?.id, latestDetection?.ranges]);

  const rename = useMutation({
    mutationFn: async (name: string) => {
      await updateProject(projectId, { name });
      return getProject(projectId);
    },
    onSuccess: (next) => {
      applyDetail(next);
      setNameDraft(null);
      setMessage('Proyecto renombrado.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const setPreset = useMutation({
    mutationFn: async (silencePreset: SilencePreset) => {
      await updateProject(projectId, { silencePreset });
      return getProject(projectId);
    },
    onSuccess: applyDetail,
    onError: (error: Error) => setMessage(error.message),
  });

  const removeProject = useMutation({
    mutationFn: () => deleteProject(projectId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      window.location.hash = '#/projects';
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const createCut = useMutation({
    mutationFn: () => addCut(projectId, { sourceInMs: inMs, sourceOutMs: outMs }),
    onSuccess: (next) => {
      applyDetail(next);
      setMessage('Corte añadido.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const toggleCut = useMutation({
    mutationFn: (cut: EdlCutRecord) =>
      updateCut(projectId, cut.id, { enabled: !cut.enabled }),
    onSuccess: applyDetail,
    onError: (error: Error) => setMessage(error.message),
  });

  const removeCut = useMutation({
    mutationFn: (cutId: string) => deleteCut(projectId, cutId),
    onSuccess: applyDetail,
    onError: (error: Error) => setMessage(error.message),
  });

  const detect = useMutation({
    mutationFn: () =>
      detectSilences(
        projectId,
        detail?.silencePreset,
        thresholdDb.trim() !== '' ? Number(thresholdDb) : undefined,
      ),
    onSuccess: (result) => {
      setDetectJobId(result.jobId);
      setMessage('Analizando el audio…');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const apply = useMutation({
    mutationFn: () => applySilence(projectId, latestDetection?.id ?? '', selectedRanges),
    onSuccess: (next) => {
      applyDetail(next);
      void queryClient.invalidateQueries({ queryKey: ['silences', projectId] });
      setMessage('Cortes aplicados.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const restore = useMutation({
    mutationFn: (versionId: string) => restoreVersion(projectId, versionId),
    onSuccess: (next) => {
      applyDetail(next);
      setMessage('EDL restaurada como versión nueva.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const sourceToOutputMs = useCallback(
    (sourceMs: number): number | null => {
      if (!detail) return null;
      for (const segment of detail.timeline.segments) {
        if (sourceMs >= segment.sourceInMs && sourceMs <= segment.sourceOutMs) {
          return segment.outputInMs + (sourceMs - segment.sourceInMs);
        }
      }
      const next = detail.timeline.segments.find((segment) => segment.sourceInMs >= sourceMs);
      return next ? next.outputInMs : null;
    },
    [detail],
  );

  const seek = useCallback(
    (sourceMs: number) => {
      if (previewMode === 'final') {
        const outputMs = sourceToOutputMs(sourceMs);
        const player = playerRef.current;
        if (outputMs !== null && player) {
          player.seekTo(Math.round((outputMs * 30) / 1000));
        }
      } else {
        const video = videoRef.current;
        if (video) video.currentTime = sourceMs / 1000;
      }
      setInMs(sourceMs);
    },
    [previewMode, sourceToOutputMs],
  );

  useEffect(() => {
    if (previewMode !== 'final') return;
    const player = playerRef.current;
    if (!player || !detail) return;
    const onFrame = (event: { detail: { frame: number } }): void => {
      const outputMs = (event.detail.frame / 30) * 1000;
      const segment = detail.timeline.segments.find(
        (item) => outputMs >= item.outputInMs && outputMs <= item.outputOutMs,
      );
      if (segment) {
        setCurrentMs(Math.round(segment.sourceInMs + (outputMs - segment.outputInMs)));
      }
    };
    player.addEventListener('frameupdate', onFrame);
    return () => player.removeEventListener('frameupdate', onFrame);
  }, [previewMode, detail]);

  const exportProps = useMemo(() => {
    if (!detail) return null;
    const proxy = detail.video.derivatives.find((item) => item.kind === 'proxy') ?? null;
    if (!proxy) return null;
    return buildExportProps({
      timeline: detail.timeline,
      videoUrl: derivativeUrl(proxy.path),
      words: transcript.data?.words ?? [],
      subtitlesEnabled: outputSettings.data?.subtitlesEnabled ?? false,
      style: outputSettings.data?.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE,
      overlays: detail.overlays.map((overlay) => ({
        id: overlay.id,
        kind: overlay.kind,
        mediaPath: overlay.media?.path ?? null,
        mediaDurationMs: overlay.media?.durationMs ?? null,
        outputWindow: overlay.outputWindow,
        orphaned: overlay.orphaned,
        config: overlay.config,
      })),
      advanced: outputSettings.data?.advanced ?? DEFAULT_ADVANCED_OUTPUT_SETTINGS,
      watermarkMediaPath: (() => {
        const watermark = outputSettings.data?.advanced.watermark;
        if (!watermark) return null;
        return mediaList.data?.data.find((asset) => asset.id === watermark.mediaId)?.path ?? null;
      })(),
    });
  }, [detail, transcript.data, outputSettings.data, mediaList.data]);

  const keptMs = useMemo(
    () =>
      detail?.timeline.segments.reduce(
        (total, segment) => total + (segment.sourceOutMs - segment.sourceInMs),
        0,
      ) ?? 0,
    [detail],
  );

  if (project.isLoading) {
    return (
      <main className="mx-auto flex max-w-6xl items-center gap-2 px-6 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando proyecto…
      </main>
    );
  }

  if (project.error || !detail) {
    return (
      <main className="mx-auto max-w-6xl px-6 py-10">
        <a href="#/projects" className="text-xs text-muted-foreground hover:text-foreground">
          ← Proyectos
        </a>
        <Card className="mt-4 border-fail/40">
          <CardHeader>
            <CardTitle>No se pudo abrir el proyecto</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {project.error instanceof Error ? project.error.message : String(project.error)}
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 px-6 py-8">
      <header className="flex flex-wrap items-center gap-3">
        <a
          href="#/projects"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Proyectos
        </a>
        <div className="min-w-0 flex-1">
          <input
            value={nameDraft ?? detail.name}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={() => {
              const trimmed = (nameDraft ?? '').trim();
              if (nameDraft !== null && trimmed && trimmed !== detail.name) rename.mutate(trimmed);
              else setNameDraft(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') setNameDraft(null);
            }}
            aria-label="Nombre del proyecto"
            className="w-full rounded-md border border-transparent bg-transparent px-1 py-0.5 text-2xl font-semibold tracking-tight hover:border-border focus:border-input focus:outline-none"
          />
          <p className="px-1 text-xs text-muted-foreground">
            {detail.video.originalName} · {detail.video.width}×{detail.video.height} ·{' '}
            {detail.video.fps ? `${detail.video.fps} fps` : 'fps —'}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="text-fail"
          disabled={removeProject.isPending}
          onClick={() => {
            if (
              window.confirm(
                'Se borrarán el proyecto, sus cortes y el historial. El vídeo original se conserva. ¿Continuar?',
              )
            ) {
              removeProject.mutate();
            }
          }}
        >
          <Trash2 className="h-4 w-4" /> Borrar proyecto
        </Button>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
        <Card className="h-fit">
          <CardContent className="space-y-3 p-3">
            {previewMode === 'final' && exportProps ? (
              <MonologuePlayer inputProps={exportProps} playerRef={playerRef} />
            ) : proxy ? (
              <video
                ref={videoRef}
                src={derivativeUrl(proxy.path)}
                controls
                playsInline
                preload="metadata"
                className="aspect-[9/16] w-full rounded-md bg-black"
                onTimeUpdate={(event) =>
                  setCurrentMs(Math.round(event.currentTarget.currentTime * 1000))
                }
              />
            ) : (
              <div className="flex aspect-[9/16] w-full items-center justify-center rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                Este vídeo aún no tiene proxy. Prepáralo desde la biblioteca para editar con fluidez.
              </div>
            )}
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant={previewMode === 'proxy' ? 'default' : 'outline'}
                className="flex-1"
                onClick={() => setPreviewMode('proxy')}
              >
                Proxy
              </Button>
              <Button
                size="sm"
                variant={previewMode === 'final' ? 'default' : 'outline'}
                className="flex-1"
                disabled={!proxy || !exportProps}
                onClick={() => setPreviewMode('final')}
              >
                Vista final
              </Button>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-muted-foreground">Original</dt>
                <dd className="font-medium">{formatDuration(detail.video.durationMs)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Resultado</dt>
                <dd className="font-medium text-ok">{formatDuration(keptMs)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Eliminado</dt>
                <dd className="font-medium text-fail">{formatDuration(duration - keptMs)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Cortes</dt>
                <dd className="font-medium">
                  {detail.cuts.filter((cut) => cut.enabled).length}/{detail.cuts.length}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-5">
          <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
            Sigue los pasos en orden. Las tarjetas marcadas como{' '}
            <span className="font-medium text-warn">Opcional</span> puedes saltarlas;{' '}
            <span className="font-medium text-foreground">Exportar</span> es el último paso.
          </p>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-sm">
                <StepBadge step="Paso 1" label="Línea de tiempo" />
              </CardTitle>
              <span className="text-xs text-muted-foreground">
                {formatTime(currentMs)} · verde conservado, rojo cortado
              </span>
            </CardHeader>
            <CardContent className="space-y-3">
              <Timeline detail={detail} markers={markers.data ?? []} onSeek={seek} />
              <div className="flex flex-wrap items-end gap-2 text-xs">
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Entra (s)
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={(inMs / 1000).toFixed(1)}
                    onChange={(event) => setInMs(Math.round(Number(event.target.value) * 1000))}
                    className="w-24 rounded-md border border-input bg-transparent px-2 py-1 text-sm text-foreground"
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Sale (s)
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={(outMs / 1000).toFixed(1)}
                    onChange={(event) => setOutMs(Math.round(Number(event.target.value) * 1000))}
                    className="w-24 rounded-md border border-input bg-transparent px-2 py-1 text-sm text-foreground"
                  />
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setInMs(currentMs);
                    setOutMs(Math.min(currentMs + 1000, duration));
                  }}
                >
                  Usar posición
                </Button>
                <Button
                  size="sm"
                  disabled={createCut.isPending || outMs <= inMs}
                  onClick={() => createCut.mutate()}
                >
                  <Plus className="h-4 w-4" /> Añadir corte
                </Button>
              </div>
            </CardContent>
          </Card>

          <TranscriptPanel
            projectId={projectId}
            videoId={detail.videoId}
            cuts={detail.cuts}
            currentMs={currentMs}
            onSeek={seek}
            onProjectUpdated={applyDetail}
            onMessage={setMessage}
            step="Paso 2"
            optional
          />

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-sm">
                <StepBadge step="Paso 3" label="Silencios" optional />
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={detail.silencePreset}
                  onChange={(event) => {
                    setThresholdDb('');
                    setPreset.mutate(event.target.value as SilencePreset);
                  }}
                  aria-label="Preset de silencios"
                  className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                >
                  {PRESETS.map((preset) => (
                    <option key={preset.value} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1 text-muted-foreground">
                  Umbral
                  <input
                    type="number"
                    min={-60}
                    max={-5}
                    step={1}
                    value={thresholdDb}
                    onChange={(event) => setThresholdDb(event.target.value)}
                    placeholder={`${PRESETS.find((preset) => preset.value === detail.silencePreset)?.noiseDb ?? -35}`}
                    title="Umbral de silencio en dBFS. Vacío = el del preset. Si hay ruido de fondo, usa un valor menos negativo (p. ej. -20)."
                    aria-label="Umbral de silencio en dB"
                    className="w-16 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                  dB
                </label>
                <Button
                  size="sm"
                  disabled={detect.isPending || detectStatus === 'running' || detectStatus === 'queued'}
                  onClick={() => detect.mutate()}
                >
                  {detectStatus === 'running' || detectStatus === 'queued' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  Detectar
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {PRESETS.find((preset) => preset.value === detail.silencePreset)?.hint}.
                La detección solo propone: nada se corta hasta que lo apliques. Si hay ruido de
                fondo y no detecta silencios, sube el umbral (p. ej. −25 o −20 dB).
              </p>

              {detectJobId && detectStatus && detectStatus !== 'done' ? (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">
                    {detectStatus === 'error'
                      ? `Falló: ${detectJob.data?.error ?? 'error desconocido'}`
                      : `${detectJob.data?.stage ?? 'en cola'} · ${Math.round(detectJob.data?.progress ?? 0)} %`}
                  </p>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${detectJob.data?.progress ?? 0}%` }}
                    />
                  </div>
                </div>
              ) : null}

              {latestDetection ? (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {latestDetection.ranges.length} silencio
                    {latestDetection.ranges.length === 1 ? '' : 's'} ·{' '}
                    {latestDetection.meanVolumeDb !== null
                      ? `nivel medio ${latestDetection.meanVolumeDb.toFixed(1)} dB`
                      : 'nivel desconocido'}
                    {' '}· umbral {latestDetection.params.noiseDb} dB · mínimo{' '}
                    {(latestDetection.params.minDurationMs / 1000).toFixed(2)} s
                    {latestDetection.params.gainDb > 0
                      ? ` · análisis +${latestDetection.params.gainDb} dB`
                      : ''}
                  </p>
                  {latestDetection.ranges.length ? (
                    <ul className="max-h-48 space-y-1 overflow-auto pr-1">
                      {latestDetection.ranges.map((range, index) => (
                        <li key={`${range.startMs}-${index}`}>
                          <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-accent">
                            <input
                              type="checkbox"
                              checked={selectedRanges.includes(index)}
                              onChange={(event) =>
                                setSelectedRanges((previous) =>
                                  event.target.checked
                                    ? [...previous, index].sort((a, b) => a - b)
                                    : previous.filter((item) => item !== index),
                                )
                              }
                            />
                            <span className="tabular-nums">
                              {formatTime(range.startMs)} → {formatTime(range.endMs)}
                            </span>
                            <span className="text-muted-foreground">
                              ({formatTime(range.endMs - range.startMs)})
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No se encontraron silencios con este umbral. Si la grabación tiene ruido
                  ambiente, prueba a subir el umbral (p. ej. −25 o −20 dB).
                    </p>
                  )}
                  <Button
                    size="sm"
                    disabled={
                      latestDetection.appliedAt !== null ||
                      !selectedRanges.length ||
                      apply.isPending
                    }
                    onClick={() => apply.mutate()}
                  >
                    <Check className="h-4 w-4" />
                    {latestDetection.appliedAt
                      ? 'Ya aplicada'
                      : `Aplicar ${selectedRanges.length} corte${selectedRanges.length === 1 ? '' : 's'}`}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Todavía no hay detecciones. Pulsa «Detectar» para analizar el audio del original.
                </p>
              )}
            </CardContent>
          </Card>

          <MarkersPanel
            projectId={projectId}
            videoId={detail.videoId}
            currentMs={currentMs}
            onSeek={seek}
            onProjectUpdated={applyDetail}
            onMessage={setMessage}
            step="Paso 4"
            optional
          />

          <SuggestionsPanel
            projectId={projectId}
            detail={detail}
            onProjectUpdated={applyDetail}
            onMessage={setMessage}
            step="Paso 5"
            optional
          />

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">
                <StepBadge step="Paso 6" label={`Cortes (${detail.cuts.length})`} />
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1">
              {!detail.cuts.length ? (
                <p className="text-xs text-muted-foreground">
                  Sin cortes. La duración resultante es la del original.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="pb-2 font-medium">Activo</th>
                      <th className="pb-2 font-medium">Motivo</th>
                      <th className="pb-2 font-medium">Rango</th>
                      <th className="pb-2 font-medium">Duración</th>
                      <th className="pb-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.cuts.map((cut) => (
                      <tr key={cut.id} className="border-t border-border/60">
                        <td className="py-1.5">
                          <input
                            type="checkbox"
                            checked={cut.enabled}
                            aria-label="Activar corte"
                            onChange={() => toggleCut.mutate(cut)}
                          />
                        </td>
                        <td className="py-1.5">{REASON_LABELS[cut.reason]}</td>
                        <td className="py-1.5 tabular-nums">
                          <button
                            type="button"
                            className="hover:underline"
                            onClick={() => seek(cut.sourceInMs)}
                          >
                            {formatTime(cut.sourceInMs)} → {formatTime(cut.sourceOutMs)}
                          </button>
                        </td>
                        <td className="py-1.5 tabular-nums text-muted-foreground">
                          {formatTime(cut.sourceOutMs - cut.sourceInMs)}
                        </td>
                        <td className="py-1.5 text-right">
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label="Borrar corte"
                            className="h-7 w-7 text-muted-foreground hover:text-fail"
                            onClick={() => removeCut.mutate(cut.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          <OverlayPanel
            projectId={projectId}
            videoId={detail.videoId}
            detail={detail}
            currentMs={currentMs}
            onProjectUpdated={applyDetail}
            onMessage={setMessage}
            step="Paso 7"
            optional
          />

          <ExportPanel
            projectId={projectId}
            videoId={detail.videoId}
            detail={detail}
            onProjectUpdated={applyDetail}
            onMessage={setMessage}
            stepStyle="Paso 8"
            stepExport="Paso 10"
            beforeExport={
              <>
              <AutoEditPanel
                projectId={projectId}
                hasTranscript={Boolean(transcript.data?.wordCount)}
                step="Paso 9"
                optional
                onMessage={setMessage}
                onCompleted={() => {
              void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
              void queryClient.invalidateQueries({ queryKey: ['versions', projectId] });
              void queryClient.invalidateQueries({ queryKey: ['output', projectId] });
              void queryClient.invalidateQueries({ queryKey: ['exports', projectId] });
              void queryClient.invalidateQueries({ queryKey: ['transcript', videoId ?? ''] });
            }}
          />

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Scissors className="h-4 w-4 text-muted-foreground" /> Historial de versiones
              </CardTitle>
              <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Referencia
              </span>
            </CardHeader>
            <CardContent className="space-y-1">
              {!versions.data?.length ? (
                <p className="text-xs text-muted-foreground">Sin versiones todavía.</p>
              ) : (
                <ul className="divide-y divide-border/60 text-xs">
                  {versions.data.map((version, index) => (
                    <li key={version.id} className="flex items-center gap-2 py-1.5">
                      <span className="text-muted-foreground tabular-nums">v{versions.data.length - index}</span>
                      <span className="flex-1 truncate">
                        {version.label ?? 'cambio'}
                        <span className="text-muted-foreground">
                          {' '}· {version.cutCount} corte{version.cutCount === 1 ? '' : 's'} ·{' '}
                          {new Date(version.createdAt).toLocaleTimeString('es-ES')}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={restore.isPending}
                        onClick={() => restore.mutate(version.id)}
                      >
                        <Undo2 className="h-3.5 w-3.5" /> Restaurar
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
              </>
            }
          />

        </div>
      </div>
    </main>
  );
}
