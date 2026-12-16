import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  Loader2,
  Music,
  Save,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_SUBTITLE_STYLE,
  SUBTITLE_PRESET_NAMES,
  SUBTITLE_PRESETS,
  type AudioSettings,
  type ExportRecord,
  type OutputSettings,
  type ProjectDetail,
  type SubtitleStyle,
} from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  cancelJob,
  createExport,
  createSubtitleStyle,
  deleteExport,
  deleteMusic,
  deleteSubtitleStyle,
  formatBytes,
  formatDuration,
  getExports,
  getOutputSettings,
  getSubtitleStyles,
  getTranscript,
  pauseJob,
  resumeJob,
  updateOutputSettings,
  uploadMusic,
} from '@/lib/api';

const ACTIVE = ['queued', 'running', 'paused'];

const STATUS_LABELS: Record<ExportRecord['status'], string> = {
  queued: 'En cola',
  running: 'Renderizando',
  paused: 'Pausado',
  done: 'Listo',
  error: 'Error',
  cancelled: 'Cancelado',
  interrupted: 'Interrumpido',
};

interface ExportPanelProps {
  projectId: string;
  videoId: string;
  detail: ProjectDetail;
  onProjectUpdated: (detail: ProjectDetail) => void;
  onMessage: (message: string) => void;
}

export function ExportPanel({
  projectId,
  videoId,
  onProjectUpdated,
  onMessage,
}: ExportPanelProps) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [style, setStyle] = useState<SubtitleStyle>(DEFAULT_SUBTITLE_STYLE);
  const [audio, setAudio] = useState<AudioSettings>(DEFAULT_AUDIO_SETTINGS);
  const [hydrated, setHydrated] = useState(false);
  const [styleName, setStyleName] = useState('');

  const outputQuery = useQuery({
    queryKey: ['output', projectId],
    queryFn: () => getOutputSettings(projectId),
    retry: 1,
  });
  const stylesQuery = useQuery({
    queryKey: ['subtitle-styles'],
    queryFn: getSubtitleStyles,
    retry: 1,
  });
  const transcriptQuery = useQuery({
    queryKey: ['transcript', videoId],
    queryFn: () => getTranscript(videoId),
    retry: 1,
  });
  const exportsQuery = useQuery({
    queryKey: ['exports', projectId],
    queryFn: () => getExports(projectId),
    retry: 1,
    refetchInterval: (query) => {
      const data = query.state.data as ExportRecord[] | undefined;
      return data?.some((item) => ACTIVE.includes(item.status)) ? 1000 : false;
    },
  });

  useEffect(() => {
    if (!outputQuery.data || hydrated) return;
    setEnabled(outputQuery.data.subtitlesEnabled);
    setStyle(outputQuery.data.subtitleStyle);
    setAudio(outputQuery.data.audio);
    setHydrated(true);
  }, [outputQuery.data, hydrated]);

  const applyDraft = (patch: Partial<OutputSettings>): void => {
    const next: OutputSettings = {
      subtitlesEnabled: patch.subtitlesEnabled ?? enabled,
      subtitleStyle: patch.subtitleStyle ?? style,
      audio: patch.audio ?? audio,
    };
    setEnabled(next.subtitlesEnabled);
    setStyle(next.subtitleStyle);
    setAudio(next.audio);
    queryClient.setQueryData(['output', projectId], next);
  };

  const save = useMutation({
    mutationFn: () =>
      updateOutputSettings(projectId, { subtitlesEnabled: enabled, subtitleStyle: style, audio }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['output', projectId], saved);
      onMessage('Ajustes de salida guardados.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const saveStyle = useMutation({
    mutationFn: () => createSubtitleStyle({ name: styleName.trim(), style }),
    onSuccess: (record) => {
      setStyleName('');
      void queryClient.invalidateQueries({ queryKey: ['subtitle-styles'] });
      onMessage(`Estilo «${record.name}» guardado.`);
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const removeStyle = useMutation({
    mutationFn: (id: string) => deleteSubtitleStyle(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['subtitle-styles'] }),
    onError: (error: Error) => onMessage(error.message),
  });

  const upload = useMutation({
    mutationFn: (file: File) => uploadMusic(projectId, file),
    onSuccess: (result) => {
      queryClient.setQueryData(['output', projectId], result.settings);
      setEnabled(result.settings.subtitlesEnabled);
      setStyle(result.settings.subtitleStyle);
      setAudio(result.settings.audio);
      onProjectUpdated(result.project);
      onMessage('Música añadida al proyecto.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const removeMusic = useMutation({
    mutationFn: () => deleteMusic(projectId),
    onSuccess: (saved) => {
      queryClient.setQueryData(['output', projectId], saved);
      setAudio(saved.audio);
      onMessage('Música quitada.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const startExport = useMutation({
    mutationFn: async () => {
      await updateOutputSettings(projectId, {
        subtitlesEnabled: enabled,
        subtitleStyle: style,
        audio,
      });
      return createExport(projectId);
    },
    onSuccess: (result) => {
      onMessage(`Export encolado (${result.exportId.slice(0, 8)}).`);
      void queryClient.invalidateQueries({ queryKey: ['exports', projectId] });
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const jobAction = useMutation({
    mutationFn: ({ jobId, action }: { jobId: string; action: 'pause' | 'resume' | 'cancel' }) =>
      action === 'pause'
        ? pauseJob(jobId)
        : action === 'resume'
          ? resumeJob(jobId)
          : cancelJob(jobId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['exports', projectId] }),
    onError: (error: Error) => onMessage(error.message),
  });

  const removeExport = useMutation({
    mutationFn: (id: string) => deleteExport(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['exports', projectId] }),
    onError: (error: Error) => onMessage(error.message),
  });

  const exportsList = exportsQuery.data ?? [];
  const activeExport = exportsList.find((item) => ACTIVE.includes(item.status)) ?? null;
  const hasTranscript = Boolean(transcriptQuery.data?.wordCount);

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-sm">Subtítulos y audio</CardTitle>
          <Button
            size="sm"
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate()}
          >
            <Save className="h-4 w-4" /> Guardar ajustes
          </Button>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <section className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => applyDraft({ subtitlesEnabled: event.target.checked })}
              />
              Subtítulos animados (palabra a palabra)
            </label>
            {enabled && !hasTranscript ? (
              <p className="text-warn">
                Este vídeo no tiene transcripción con palabras. Transcríbelo antes de exportar
                con subtítulos o desactívalos.
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5">
              {SUBTITLE_PRESET_NAMES.map((name) => {
                const preset = SUBTITLE_PRESETS[name];
                const active =
                  JSON.stringify(preset.style) === JSON.stringify(style);
                return (
                  <Button
                    key={name}
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    title={preset.hint}
                    onClick={() =>
                      applyDraft({ subtitleStyle: { ...preset.style }, subtitlesEnabled: true })
                    }
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="flex flex-col gap-1 text-muted-foreground">
                Tamaño ({style.fontSize}px)
                <input
                  type="range"
                  min={36}
                  max={140}
                  step={2}
                  value={style.fontSize}
                  onChange={(event) =>
                    applyDraft({
                      subtitleStyle: { ...style, fontSize: Number(event.target.value) },
                    })
                  }
                />
              </label>
              <label className="flex flex-col gap-1 text-muted-foreground">
                Posición
                <select
                  value={style.position}
                  onChange={(event) =>
                    applyDraft({
                      subtitleStyle: {
                        ...style,
                        position: event.target.value as SubtitleStyle['position'],
                      },
                    })
                  }
                  className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                >
                  <option value="top">Arriba</option>
                  <option value="center">Centro</option>
                  <option value="bottom">Abajo</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-muted-foreground">
                Color activo
                <input
                  type="color"
                  value={style.highlightColor}
                  onChange={(event) =>
                    applyDraft({
                      subtitleStyle: { ...style, highlightColor: event.target.value },
                    })
                  }
                  className="h-7 w-full rounded border border-input bg-transparent"
                />
              </label>
              <label className="flex cursor-pointer items-center gap-2 self-end text-muted-foreground">
                <input
                  type="checkbox"
                  checked={style.uppercase}
                  onChange={(event) =>
                    applyDraft({ subtitleStyle: { ...style, uppercase: event.target.checked } })
                  }
                />
                Mayúsculas
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                value={styleName}
                onChange={(event) => setStyleName(event.target.value)}
                placeholder="Nombre del estilo"
                aria-label="Nombre del estilo"
                className="w-44 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!styleName.trim() || saveStyle.isPending}
                onClick={() => saveStyle.mutate()}
              >
                Guardar estilo
              </Button>
              {stylesQuery.data?.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {stylesQuery.data.map((record) => (
                    <span
                      key={record.id}
                      className="inline-flex items-center rounded-full border border-border pl-2 text-xs"
                    >
                      <button
                        type="button"
                        className="pr-1 hover:text-primary"
                        title={record.name}
                        onClick={() => applyDraft({ subtitleStyle: record.style })}
                      >
                        {record.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Borrar estilo ${record.name}`}
                        className="px-1.5 py-1 text-muted-foreground hover:text-fail"
                        onClick={() => removeStyle.mutate(record.id)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          <section className="space-y-2 border-t border-border/60 pt-3">
            <p className="flex items-center gap-2 font-medium">
              <Music className="h-3.5 w-3.5" /> Audio (se aplica al export)
            </p>
            <div className="flex flex-wrap gap-4">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={audio.eqCompressor}
                  onChange={(event) =>
                    applyDraft({ audio: { ...audio, eqCompressor: event.target.checked } })
                  }
                />
                EQ + compresor
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={audio.denoise}
                  onChange={(event) =>
                    applyDraft({ audio: { ...audio, denoise: event.target.checked } })
                  }
                />
                Reducir ruido (afftdn)
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={audio.normalize}
                  onChange={(event) =>
                    applyDraft({ audio: { ...audio, normalize: event.target.checked } })
                  }
                />
                Normalizar a −14 LUFS (dos pasadas)
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-input px-2 py-1 text-muted-foreground hover:text-foreground">
                <Upload className="h-3.5 w-3.5" />
                {upload.isPending ? 'Subiendo…' : 'Añadir música'}
                <input
                  type="file"
                  accept=".mp3,.m4a,.aac,.wav,.flac,.ogg,.opus,audio/*"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) upload.mutate(file);
                    event.target.value = '';
                  }}
                />
              </label>
              {audio.music ? (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1">
                  <Music className="h-3.5 w-3.5" />
                  {audio.music.originalName}
                  <button
                    type="button"
                    aria-label="Quitar música"
                    className="text-muted-foreground hover:text-fail"
                    onClick={() => removeMusic.mutate()}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              ) : (
                <span className="text-muted-foreground">Sin música de fondo</span>
              )}
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <label className="flex flex-col gap-1 text-muted-foreground">
                Volumen música ({audio.musicVolumeDb} dB)
                <input
                  type="range"
                  min={-40}
                  max={0}
                  step={1}
                  value={audio.musicVolumeDb}
                  disabled={!audio.music}
                  onChange={(event) =>
                    applyDraft({
                      audio: { ...audio, musicVolumeDb: Number(event.target.value) },
                    })
                  }
                />
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={audio.ducking}
                  disabled={!audio.music}
                  onChange={(event) =>
                    applyDraft({ audio: { ...audio, ducking: event.target.checked } })
                  }
                />
                Bajar música cuando hablas (ducking)
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={audio.loop}
                  disabled={!audio.music}
                  onChange={(event) =>
                    applyDraft({ audio: { ...audio, loop: event.target.checked } })
                  }
                />
                Repetir si es más corta
              </label>
            </div>
            <p className="text-muted-foreground">
              La preview reproduce el proxy sin procesar; la cadena de audio se aplica al
              generar el MP4.
            </p>
          </section>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-sm">Exportar</CardTitle>
          <Button
            size="sm"
            disabled={startExport.isPending || Boolean(activeExport)}
            onClick={() => startExport.mutate()}
          >
            {startExport.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            Exportar vídeo
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <p className="text-muted-foreground">
            1080×1920 · 30 fps · H.264/AAC · NVENC preferido · se guarda en exports/.
          </p>

          {activeExport ? (
            <div className="space-y-2 rounded-md border border-border bg-background/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {STATUS_LABELS[activeExport.status]} · {activeExport.stage ?? 'en cola'} ·{' '}
                  {Math.round(activeExport.progress)} %
                  {activeExport.encoder ? ` · ${activeExport.encoder}` : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  {activeExport.jobId ? (
                    <>
                      {activeExport.status === 'paused' ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            jobAction.mutate({ jobId: activeExport.jobId ?? '', action: 'resume' })
                          }
                        >
                          Reanudar
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            jobAction.mutate({ jobId: activeExport.jobId ?? '', action: 'pause' })
                          }
                        >
                          Pausar
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-fail"
                        onClick={() =>
                          jobAction.mutate({ jobId: activeExport.jobId ?? '', action: 'cancel' })
                        }
                      >
                        <Square className="h-3.5 w-3.5" /> Cancelar
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${activeExport.progress}%` }}
                />
              </div>
            </div>
          ) : null}

          {!exportsList.length ? (
            <p className="text-muted-foreground">Todavía no hay exports de este proyecto.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {exportsList.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="w-20 font-medium">{STATUS_LABELS[item.status]}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {new Date(item.createdAt).toLocaleTimeString('es-ES')}
                  </span>
                  {item.status === 'done' ? (
                    <>
                      <span>{formatDuration(item.durationMs)}</span>
                      <span className="text-muted-foreground">
                        {item.sizeBytes !== null ? formatBytes(item.sizeBytes) : '—'}
                        {item.encoder ? ` · ${item.encoder}` : ''}
                      </span>
                      {item.fileUrl ? (
                        <a
                          href={item.fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-ok hover:underline"
                        >
                          Abrir MP4
                        </a>
                      ) : null}
                    </>
                  ) : item.error ? (
                    <span className="min-w-0 flex-1 truncate text-fail" title={item.error}>
                      {item.error}
                    </span>
                  ) : null}
                  {!ACTIVE.includes(item.status) ? (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Borrar export"
                      className="ml-auto h-6 w-6 text-muted-foreground hover:text-fail"
                      disabled={removeExport.isPending}
                      onClick={() => {
                        if (window.confirm('¿Borrar este MP4 exportado? No se puede deshacer.')) {
                          removeExport.mutate(item.id);
                        }
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
