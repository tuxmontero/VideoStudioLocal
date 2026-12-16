import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Pencil, Search, Sparkles, Trash2, Type, X } from 'lucide-react';
import type { EdlCutRecord, Job, ProjectDetail, TranscriptWord } from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StepBadge } from '@/components/ui/step-badge';
import {
  cancelJob,
  cutFromFillers,
  cutFromText,
  deleteTranscript,
  getJob,
  getTranscript,
  transcribeVideo,
  updateTranscriptWords,
} from '@/lib/api';

function formatTime(ms: number): string {
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

const TERMINAL = ['done', 'error', 'cancelled', 'interrupted'];

function isCovered(word: TranscriptWord, cuts: readonly EdlCutRecord[]): boolean {
  return cuts.some(
    (cut) =>
      cut.enabled && cut.sourceInMs <= word.endMs && cut.sourceOutMs >= word.startMs,
  );
}

interface TranscriptPanelProps {
  projectId: string;
  videoId: string;
  cuts: readonly EdlCutRecord[];
  currentMs: number;
  onSeek: (sourceMs: number) => void;
  onProjectUpdated: (detail: ProjectDetail) => void;
  onMessage: (message: string) => void;
  step?: string;
  optional?: boolean;
}

export function TranscriptPanel({
  projectId,
  videoId,
  cuts,
  currentMs,
  onSeek,
  onProjectUpdated,
  onMessage,
  step,
  optional = false,
}: TranscriptPanelProps) {
  const queryClient = useQueryClient();
  const [language, setLanguage] = useState<'es' | 'auto'>('es');
  const [jobId, setJobId] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<number, string>>({});

  const transcript = useQuery({
    queryKey: ['transcript', videoId],
    queryFn: () => getTranscript(videoId),
    retry: 1,
  });

  const job = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => getJob(jobId ?? ''),
    enabled: Boolean(jobId),
    refetchInterval: (state) => {
      const status = (state.state.data as Job | undefined)?.status;
      return status && TERMINAL.includes(status) ? false : 1000;
    },
    retry: 0,
  });

  const jobStatus = job.data?.status ?? null;
  useEffect(() => {
    if (jobStatus === 'done') {
      void queryClient.invalidateQueries({ queryKey: ['transcript', videoId] });
      onMessage('Transcripción lista.');
    } else if (jobStatus === 'error') {
      onMessage(`La transcripción falló: ${job.data?.error ?? 'error desconocido'}`);
    } else if (jobStatus === 'cancelled') {
      onMessage('Transcripción cancelada.');
    }
  }, [jobStatus, job.data?.error, queryClient, videoId, onMessage]);

  // Esc cancela la selección de palabras o la edición de texto sin guardar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setSelection(null);
      setEditing(false);
      setDraft({});
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const data = transcript.data ?? null;
  const words = data?.words ?? [];

  const fillers = useMemo(
    () => words.filter((word) => word.isFiller && !isCovered(word, cuts)),
    [words, cuts],
  );

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [] as number[];
    return words
      .filter((word) => word.word.toLowerCase().includes(needle))
      .map((word) => word.idx);
  }, [words, query]);

  const startTranscribe = useMutation({
    mutationFn: () => transcribeVideo(videoId, language),
    onSuccess: (result) => {
      setJobId(result.jobId);
      onMessage('Transcribiendo en local con faster-whisper…');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const saveWords = useMutation({
    mutationFn: (edits: Array<{ idx: number; word: string }>) =>
      updateTranscriptWords(videoId, edits),
    onSuccess: (updated) => {
      queryClient.setQueryData(['transcript', videoId], updated);
      setEditing(false);
      setDraft({});
      onMessage(
        `Texto corregido: ${updated.wordCount} palabras. Los subtítulos usarán el texto nuevo.`,
      );
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const removeTranscript = useMutation({
    mutationFn: () => deleteTranscript(videoId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['transcript', videoId] });
      setSelection(null);
      onMessage('Transcripción borrada. Los cortes existentes siguen intactos.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const cutSelection = useMutation({
    mutationFn: () => {
      if (!selection) throw new Error('Selecciona primero una o varias palabras.');
      return cutFromText(projectId, {
        startIndex: selection.start,
        endIndex: selection.end,
        paddingMs: 80,
      });
    },
    onSuccess: (result) => {
      onProjectUpdated(result.project);
      setSelection(null);
      onMessage(
        result.created
          ? 'Corte por texto añadido.'
          : 'Ese rango ya tenía un corte por texto; no se ha duplicado.',
      );
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const cutFillers = useMutation({
    mutationFn: () => cutFromFillers(projectId),
    onSuccess: (result) => {
      onProjectUpdated(result.project);
      onMessage(
        `Muletillas cortadas: ${result.created}` +
          (result.skipped ? ` (${result.skipped} ya estaban cubiertas)` : ''),
      );
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const clickWord = (index: number): void => {
    setSelection((previous) => {
      if (!previous) return { start: index, end: index };
      if (index < previous.start) return { start: index, end: previous.start };
      return { start: previous.start, end: index };
    });
  };

  const edits = useMemo(
    () =>
      words
        .filter((word) => {
          const value = (draft[word.idx] ?? word.word).trim();
          return value !== '' && value !== word.word;
        })
        .map((word) => ({ idx: word.idx, word: (draft[word.idx] ?? word.word).trim() })),
    [words, draft],
  );
  const hasEmptyDraft = useMemo(
    () => words.some((word) => (draft[word.idx] ?? word.word).trim() === ''),
    [words, draft],
  );

  const startEditing = (): void => {
    setDraft(Object.fromEntries(words.map((word) => [word.idx, word.word])));
    setEditing(true);
    setSelection(null);
  };

  const cancelEditing = (): void => {
    setEditing(false);
    setDraft({});
  };

  const running =
    jobStatus === 'queued' || jobStatus === 'running' || startTranscribe.isPending;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-sm">
          <StepBadge step={step} label="Transcripción" optional={optional} />
        </CardTitle>
        <div className="flex items-center gap-2">
          <select
            value={language}
            onChange={(event) => setLanguage(event.target.value as 'es' | 'auto')}
            aria-label="Idioma de la transcripción"
            className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
          >
            <option value="es">Español</option>
            <option value="auto">Automático</option>
          </select>
          <Button
            size="sm"
            disabled={running}
            onClick={() => startTranscribe.mutate()}
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {data ? 'Re-transcribir' : 'Transcribir'}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          faster-whisper corre en local (worker GPU) con timestamps por palabra. Re-transcribir
          reemplaza el texto y no toca los cortes.
        </p>

        {jobId && jobStatus && !TERMINAL.includes(jobStatus) ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {job.data?.stage ?? 'en cola'} · {Math.round(job.data?.progress ?? 0)} %
              </span>
              {jobStatus === 'running' ? (
                <button
                  type="button"
                  className="text-fail hover:underline"
                  onClick={() => {
                    void cancelJob(jobId).catch((error: Error) => onMessage(error.message));
                  }}
                >
                  Cancelar
                </button>
              ) : null}
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${job.data?.progress ?? 0}%` }}
              />
            </div>
          </div>
        ) : null}

        {jobStatus === 'error' && jobId ? (
          <p className="text-xs text-fail">
            Falló: {job.data?.error ?? 'error desconocido'}
          </p>
        ) : null}

        {transcript.isLoading ? (
          <p className="text-xs text-muted-foreground">Cargando transcripción…</p>
        ) : null}

        {!transcript.isLoading && !data ? (
          <p className="text-xs text-muted-foreground">
            Sin transcripción todavía. Pulsa «Transcribir» para convertir el audio en texto
            editable.
          </p>
        ) : null}

        {data ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[160px] flex-1">
                <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && matches.length) {
                      const first = words[matches[0] ?? 0];
                      if (first) onSeek(first.startMs);
                    }
                  }}
                  placeholder="Buscar en la transcripción…"
                  aria-label="Buscar en la transcripción"
                  className="w-full rounded-md border border-input bg-transparent py-1 pl-7 pr-2 text-xs text-foreground"
                />
              </div>
              {query.trim() ? (
                <span className="text-xs text-muted-foreground">{matches.length} coincidencias</span>
              ) : null}
              {!editing ? (
                <Button size="sm" variant="outline" onClick={startEditing}>
                  <Pencil className="h-4 w-4" /> Corregir texto
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    disabled={!edits.length || hasEmptyDraft || saveWords.isPending}
                    onClick={() => saveWords.mutate(edits)}
                  >
                    {saveWords.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                    Guardar cambios ({edits.length})
                  </Button>
                  <Button size="sm" variant="ghost" disabled={saveWords.isPending} onClick={cancelEditing}>
                    <X className="h-4 w-4" /> Cancelar
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={!fillers.length || cutFillers.isPending || editing}
                onClick={() => cutFillers.mutate()}
              >
                <Type className="h-4 w-4" /> Quitar muletillas ({fillers.length})
              </Button>
            </div>

            <div className="max-h-72 space-y-2 overflow-auto rounded-md border border-border bg-background/40 p-3 text-sm leading-relaxed">
              {data.phrases.map((phrase) => (
                <p key={`${phrase.startIndex}-${phrase.endIndex}`}>
                  {words.slice(phrase.startIndex, phrase.endIndex + 1).map((word) => {
                    const selected =
                      selection !== null &&
                      word.idx >= selection.start &&
                      word.idx <= selection.end;
                    const covered = isCovered(word, cuts);
                    const active = currentMs >= word.startMs && currentMs <= word.endMs;
                    const matched = matches.includes(word.idx);
                    const classes = [
                      'mx-0.5 rounded px-0.5 transition-colors hover:bg-accent',
                      covered ? 'bg-fail/20 text-fail' : '',
                      !covered && active ? 'bg-ok/20' : '',
                      !covered && !active && word.isFiller ? 'text-warn underline decoration-warn/50 decoration-dotted' : '',
                      matched ? 'ring-1 ring-warn' : '',
                      selected ? 'bg-primary text-primary-foreground' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    if (editing) {
                      const value = draft[word.idx] ?? word.word;
                      return (
                        <input
                          key={word.idx}
                          type="text"
                          value={value}
                          aria-label={`Palabra ${word.idx + 1} (${formatTime(word.startMs)})`}
                          size={Math.max(3, Math.min(24, value.length + 1))}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              [word.idx]: event.target.value,
                            }))
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && edits.length && !hasEmptyDraft) {
                              saveWords.mutate(edits);
                            }
                          }}
                          className={[
                            'mx-0.5 my-0.5 rounded border border-input bg-background px-1 py-0.5 text-sm text-foreground',
                            covered ? 'border-fail/60 text-fail' : '',
                            value.trim() === '' ? 'border-fail' : '',
                            value.trim() !== word.word ? 'border-warn bg-warn/10' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        />
                      );
                    }
                    return (
                      <button
                        key={word.idx}
                        type="button"
                        title={`${formatTime(word.startMs)} → ${formatTime(word.endMs)}${
                          word.isFiller ? ' · muletilla' : ''
                        }`}
                        onClick={() => {
                          onSeek(word.startMs);
                          clickWord(word.idx);
                        }}
                        className={classes}
                      >
                        {word.word}
                      </button>
                    );
                  })}
                </p>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {data.wordCount} palabras · {data.language} · modelo {data.model} ·{' '}
                {data.phrases.length} frases
                {editing
                  ? hasEmptyDraft
                    ? ' · no dejes palabras vacías'
                    : ' · edita las palabras y pulsa Guardar; se conservan los tiempos'
                  : selection
                    ? ` · selección: ${words[selection.start]?.word ?? ''} … ${
                        words[selection.end]?.word ?? ''
                      } (${formatTime(words[selection.start]?.startMs ?? 0)} → ${formatTime(
                        words[selection.end]?.endMs ?? 0,
                      )})`
                    : ' · clic en la primera y en la última palabra; Esc cancela'}
              </span>
              {!editing ? (
                <div className="flex items-center gap-2">
                  {selection ? (
                  <Button
                    size="sm"
                    disabled={cutSelection.isPending}
                    onClick={() => cutSelection.mutate()}
                  >
                    Cortar selección
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-fail"
                  disabled={removeTranscript.isPending}
                  onClick={() => {
                    if (window.confirm('¿Borrar la transcripción? Los cortes existentes se conservan.')) {
                      removeTranscript.mutate();
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Borrar texto
                </Button>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}