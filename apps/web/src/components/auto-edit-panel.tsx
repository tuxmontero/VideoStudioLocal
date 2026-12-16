import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Play, Save, Square, Wand2 } from 'lucide-react';
import {
  DEFAULT_AUTO_EDIT_CONFIG,
  SILENCE_PRESET_NAMES,
  type AutoEditConfig,
  type Job,
} from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StepBadge } from '@/components/ui/step-badge';
import {
  cancelJob,
  getAutomationConfig,
  getJob,
  pauseJob,
  resumeJob,
  runAutoEdit,
  updateAutomationConfig,
} from '@/lib/api';

const ACTIVE = ['queued', 'running', 'paused'];

const PRESET_LABELS: Record<AutoEditConfig['silencePreset'], string> = {
  soft: 'Suave',
  normal: 'Normal',
  aggressive: 'Agresivo',
};

const STATUS_LABELS: Record<string, string> = {
  queued: 'En cola',
  running: 'Ejecutando',
  paused: 'Pausado',
  done: 'Terminada',
  error: 'Error',
  cancelled: 'Cancelada',
  interrupted: 'Interrumpida',
};

interface AutoEditPanelProps {
  step?: string;
  optional?: boolean;
  projectId: string;
  hasTranscript: boolean;
  onMessage: (message: string) => void;
  onCompleted: () => void;
}

export function AutoEditPanel({
  projectId,
  hasTranscript,
  onMessage,
  onCompleted,
  step,
  optional = false,
}: AutoEditPanelProps) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<AutoEditConfig>({ ...DEFAULT_AUTO_EDIT_CONFIG });
  const [jobId, setJobId] = useState<string | null>(null);

  const configQuery = useQuery({
    queryKey: ['automation', projectId],
    queryFn: () => getAutomationConfig(projectId),
    retry: 1,
  });

  useEffect(() => {
    if (configQuery.data) setDraft(configQuery.data);
  }, [configQuery.data]);

  const jobQuery = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => getJob(jobId ?? ''),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = (query.state.data as Job | undefined)?.status;
      return status && ['done', 'error', 'cancelled', 'interrupted'].includes(status) ? false : 1000;
    },
    retry: 0,
  });

  const jobStatus = jobQuery.data?.status ?? null;
  const jobActive = jobId ? jobStatus === null || ACTIVE.includes(jobStatus) : false;
  const lastHandledRef = useRef('');

  useEffect(() => {
    if (!jobId || !jobStatus) return;
    const key = `${jobId}:${jobStatus}`;
    if (lastHandledRef.current === key) return;
    if (['done', 'error', 'cancelled'].includes(jobStatus)) {
      lastHandledRef.current = key;
      if (jobStatus === 'done') {
        onMessage('Autoedición terminada. Revisa las versiones nuevas y los exports.');
        onCompleted();
      } else if (jobStatus === 'error') {
        onMessage(`Autoedición fallida: ${jobQuery.data?.error ?? 'error desconocido'}`);
      } else {
        onMessage('Autoedición cancelada.');
      }
    }
  }, [jobId, jobStatus, jobQuery.data?.error, onCompleted, onMessage]);

  const save = useMutation({
    mutationFn: () => updateAutomationConfig(projectId, draft),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['automation', projectId] });
      onMessage('Receta de autoedición guardada.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const run = useMutation({
    mutationFn: () => runAutoEdit(projectId),
    onSuccess: (result) => {
      setJobId(result.jobId);
      onMessage('Autoedición encolada.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const control = useMutation({
    mutationFn: (action: 'pause' | 'resume' | 'cancel') => {
      if (!jobId) throw new Error('No hay job de autoedición activo.');
      return action === 'pause' ? pauseJob(jobId) : action === 'resume' ? resumeJob(jobId) : cancelJob(jobId);
    },
    onError: (error: Error) => onMessage(error.message),
  });

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Wand2 className="h-4 w-4" />
          <StepBadge step={step} label="Autoedición" optional={optional} />
        </CardTitle>
        <Button
          size="sm"
          variant="outline"
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          <Save className="h-3.5 w-3.5" /> Guardar receta
        </Button>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <p className="text-muted-foreground">
          Automatización determinista (sin IA): detecta silencios con FFmpeg, quita muletillas de la
          transcripción y puede activar subtítulos y exportar. Cada paso crea una versión
          restaurable en el historial.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={draft.removeSilences}
              onChange={(event) => setDraft({ ...draft, removeSilences: event.target.checked })}
            />
            Quitar silencios
          </label>
          <label className="flex items-center gap-2 text-muted-foreground">
            Preset
            <select
              value={draft.silencePreset}
              disabled={!draft.removeSilences}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  silencePreset: event.target.value as AutoEditConfig['silencePreset'],
                })
              }
              className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
            >
              {SILENCE_PRESET_NAMES.map((name) => (
                <option key={name} value={name}>
                  {PRESET_LABELS[name]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={draft.removeFillers}
              disabled={!hasTranscript}
              onChange={(event) => setDraft({ ...draft, removeFillers: event.target.checked })}
            />
            Quitar muletillas {hasTranscript ? '' : '(necesita transcripción)'}
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={draft.enableSubtitles}
              onChange={(event) => setDraft({ ...draft, enableSubtitles: event.target.checked })}
            />
            Activar subtítulos {hasTranscript ? '' : '(necesita transcripción)'}
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={draft.exportAfter}
              onChange={(event) => setDraft({ ...draft, exportAfter: event.target.checked })}
            />
            Exportar al terminar
          </label>
        </div>
        {draft.enableSubtitles && !hasTranscript ? (
          <p className="text-warn">
            Transcribe el vídeo antes de ejecutar la autoedición con subtítulos activos.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={run.isPending || jobActive}
            onClick={() => run.mutate()}
          >
            {run.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            Autoeditar
          </Button>
          {jobId && jobStatus ? (
            <span className="text-muted-foreground">
              {STATUS_LABELS[jobStatus] ?? jobStatus} · {jobQuery.data?.stage ?? 'en cola'} ·{' '}
              {Math.round(jobQuery.data?.progress ?? 0)} %
            </span>
          ) : null}
        </div>
        {jobId && jobActive ? (
          <div className="space-y-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${jobQuery.data?.progress ?? 0}%` }}
              />
            </div>
            <div className="flex gap-2">
              {jobStatus === 'paused' ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => control.mutate('resume')}
                >
                  Reanudar
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => control.mutate('pause')}>
                  Pausar
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="text-fail"
                onClick={() => control.mutate('cancel')}
              >
                <Square className="h-3.5 w-3.5" /> Cancelar
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
