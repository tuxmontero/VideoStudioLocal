import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Film, Loader2, Trash2, Upload, Wand2, X } from 'lucide-react';
import type { Job, JobStatus } from '@videostudio/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import {
  cancelJob,
  deleteVideo,
  derivativeUrl,
  formatBytes,
  formatDuration,
  getJobs,
  getVideos,
  prepareVideo,
  uploadVideo,
} from '@/lib/api';

interface UploadItem {
  id: string;
  name: string;
  percent: number;
  error?: string;
}

const JOB_BADGE: Record<JobStatus, 'ok' | 'warn' | 'fail' | 'unknown'> = {
  queued: 'unknown',
  running: 'warn',
  paused: 'warn',
  done: 'ok',
  error: 'fail',
  cancelled: 'fail',
  interrupted: 'fail',
};

function ProgressBar({ value }: { value: number }) {
  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full bg-primary transition-all" style={{ width: `${value}%` }} />
    </div>
  );
}

export default function Videos() {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const videos = useQuery({ queryKey: ['videos'], queryFn: () => getVideos(), retry: 1 });
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: getJobs, refetchInterval: 2000, retry: 1 });

  const startUpload = async (files: File[]): Promise<void> => {
    for (const file of files) {
      const id = `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setUploads((current) => [{ id, name: file.name, percent: 0 }, ...current]);
      try {
        await uploadVideo(file, (percent) => {
          setUploads((current) =>
            current.map((item) => (item.id === id ? { ...item, percent } : item)),
          );
        });
        setUploads((current) =>
          current.map((item) => (item.id === id ? { ...item, percent: 100 } : item)),
        );
        await queryClient.invalidateQueries({ queryKey: ['videos'] });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        setUploads((current) =>
          current.map((item) => (item.id === id ? { ...item, error: text } : item)),
        );
      }
    }
  };

  const prepare = useMutation({
    mutationFn: (id: string) => prepareVideo(id),
    onSuccess: () => {
      setMessage('Preparando proxy, miniatura y waveform. El progreso aparece abajo.');
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteVideo(id),
    onSuccess: () => {
      setMessage('Vídeo quitado de la biblioteca. El original se conserva en uploads/.');
      void queryClient.invalidateQueries({ queryKey: ['videos'] });
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => cancelJob(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['jobs'] }),
    onError: (error: Error) => setMessage(error.message),
  });

  const onDrop = (event: React.DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setDragging(false);
    void startUpload(Array.from(event.dataTransfer.files));
  };

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Biblioteca</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Vídeos originales</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          El original se guarda en solo lectura y nunca se modifica. Los proxies y miniaturas se
          generan aparte y se pueden rehacer tantas veces como quieras.
        </p>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      <label
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
          dragging ? 'border-ring bg-accent/40' : 'border-border bg-card/40 hover:bg-accent/20'
        }`}
      >
        <Upload className="h-6 w-6 text-muted-foreground" />
        <span className="text-sm font-medium">Arrastra un vídeo vertical o pulsa para elegirlo</span>
        <span className="text-xs text-muted-foreground">MP4, MOV, M4V, WEBM o MKV</span>
        <input
          ref={inputRef}
          type="file"
          accept=".mp4,.mov,.m4v,.webm,.mkv"
          multiple
          className="sr-only"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            void startUpload(files);
          }}
        />
      </label>

      {uploads.length ? (
        <section className="space-y-2">
          {uploads.map((item) => (
            <div key={item.id} className="rounded-lg border border-border bg-card px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-sm">{item.name}</span>
                {item.error ? (
                  <span className="text-xs text-fail">{item.error}</span>
                ) : (
                  <span className="text-xs text-muted-foreground">{item.percent}%</span>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Ocultar subida"
                  onClick={() =>
                    setUploads((current) => current.filter((entry) => entry.id !== item.id))
                  }
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
              {!item.error && item.percent < 100 ? (
                <div className="mt-2">
                  <ProgressBar value={item.percent} />
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">
            {videos.data?.total ?? 0} vídeo{(videos.data?.total ?? 0) === 1 ? '' : 's'}
          </h2>
          {videos.isFetching ? (
            <span className="text-xs text-muted-foreground">actualizando…</span>
          ) : null}
        </div>

        {videos.error ? (
          <Card className="border-fail/40">
            <CardHeader>
              <CardTitle>Sin conexión con la API</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              {videos.error instanceof Error ? videos.error.message : String(videos.error)}
            </CardContent>
          </Card>
        ) : null}

        {!videos.isLoading && !videos.data?.data.length ? (
          <Card>
            <CardContent className="pt-5 text-sm text-muted-foreground">
              Todavía no hay vídeos. Sube una toma vertical para empezar.
            </CardContent>
          </Card>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {(videos.data?.data ?? []).map((video) => {
            const thumbnail = video.derivatives.find((item) => item.kind === 'thumbnail');
            const preparing =
              prepare.isPending && prepare.variables === video.id;
            return (
              <Card key={video.id}>
                <CardContent className="flex gap-4 p-4">
                  <div className="h-32 w-20 shrink-0 overflow-hidden rounded-md bg-muted">
                    {thumbnail ? (
                      <img
                        src={`${derivativeUrl(thumbnail.path)}?v=${thumbnail.createdAt}`}
                        alt={`Miniatura de ${video.originalName}`}
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <Film className="h-6 w-6 text-muted-foreground" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={video.originalName}>
                      {video.originalName}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {formatDuration(video.durationMs)} · {video.width}×{video.height} ·{' '}
                      {formatBytes(video.sizeBytes)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {video.videoCodec ?? '—'}
                      {video.audioCodec ? ` / ${video.audioCodec}` : ''}
                      {video.fps ? ` · ${video.fps} fps` : ''}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={preparing}
                        onClick={() => prepare.mutate(video.id)}
                      >
                        {preparing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Wand2 className="h-4 w-4" />
                        )}
                        {video.derivatives.length ? 'Regenerar' : 'Preparar'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Quitar ${video.originalName} de la biblioteca`}
                        onClick={() => {
                          if (window.confirm(`¿Quitar "${video.originalName}" de la biblioteca?`)) {
                            remove.mutate(video.id);
                          }
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      {jobs.data?.data.length ? (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground">Trabajos recientes</h2>
          <Card>
            <CardContent className="divide-y divide-border/60 p-0">
              {jobs.data.data.map((job: Job) => {
                const active = job.status === 'running' || job.status === 'queued';
                return (
                  <div key={job.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <span className="w-20 font-mono text-xs text-muted-foreground">
                      {job.type}
                    </span>
                    <StatusBadge status={JOB_BADGE[job.status]} />
                    <div className="min-w-40 flex-1">
                      <ProgressBar value={job.progress} />
                    </div>
                    <span className="w-24 text-right text-xs text-muted-foreground">
                      {job.stage ?? '—'} · {Math.round(job.progress)}%
                    </span>
                    {job.lane ? (
                      <span className="hidden text-xs uppercase text-muted-foreground sm:inline">
                        {job.lane}
                      </span>
                    ) : null}
                    {active ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => cancel.mutate(job.id)}
                        disabled={cancel.isPending}
                      >
                        Cancelar
                      </Button>
                    ) : null}
                    {job.error ? (
                      <span className="w-full truncate text-xs text-fail" title={job.error}>
                        {job.error}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </section>
      ) : null}
    </main>
  );
}