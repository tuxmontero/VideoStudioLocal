import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, FolderPlus, Scissors } from 'lucide-react';
import type { ProjectDetail } from '@videostudio/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  createProject,
  derivativeUrl,
  formatDuration,
  getProjects,
  getVideos,
} from '@/lib/api';

export default function Projects() {
  const queryClient = useQueryClient();
  const [videoId, setVideoId] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const projects = useQuery({ queryKey: ['projects'], queryFn: getProjects, retry: 1 });
  const videos = useQuery({
    queryKey: ['videos', 'for-projects'],
    queryFn: () => getVideos(1, 200),
    retry: 1,
  });

  const usedVideoIds = useMemo(
    () => new Set((projects.data ?? []).map((project) => project.videoId)),
    [projects.data],
  );
  const available = (videos.data?.data ?? []).filter((video) => !usedVideoIds.has(video.id));

  const create = useMutation({
    mutationFn: (id: string) => createProject(id),
    onSuccess: (project: ProjectDetail) => {
      setMessage('Proyecto creado.');
      setVideoId('');
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      window.location.hash = `#/projects/${project.id}`;
    },
    onError: (error: Error) => setMessage(error.message),
  });

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Proyectos</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Ediciones</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Cada proyecto es una toma con su propia EDL. El vídeo original no se toca: los cortes
          solo dicen qué se conserva.
        </p>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">Nuevo proyecto</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Vídeo sin proyecto
            <select
              value={videoId}
              onChange={(event) => setVideoId(event.target.value)}
              className="rounded-md border border-input bg-transparent px-3 py-2 text-sm text-foreground"
            >
              <option value="">Elige un vídeo…</option>
              {available.map((video) => (
                <option key={video.id} value={video.id}>
                  {video.originalName} · {formatDuration(video.durationMs)}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            onClick={() => videoId && create.mutate(videoId)}
            disabled={!videoId || create.isPending}
          >
            <FolderPlus className="h-4 w-4" />
            Crear proyecto
          </Button>
          {!available.length && !videos.isLoading ? (
            <p className="text-xs text-muted-foreground">
              No quedan vídeos libres: sube otro en la biblioteca o borra un proyecto.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {projects.error ? (
        <Card className="border-fail/40">
          <CardHeader>
            <CardTitle>Sin conexión con la API</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {projects.error instanceof Error ? projects.error.message : String(projects.error)}
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">
          {projects.data?.length ?? 0} proyecto{(projects.data?.length ?? 0) === 1 ? '' : 's'}
        </h2>

        {!projects.isLoading && !projects.data?.length ? (
          <Card>
            <CardContent className="pt-5 text-sm text-muted-foreground">
              Todavía no hay proyectos. Elige un vídeo de la biblioteca para empezar a cortar.
            </CardContent>
          </Card>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          {(projects.data ?? []).map((project) => (
            <Card key={project.id}>
              <CardContent className="flex gap-4 p-4">
                <div className="h-32 w-20 shrink-0 overflow-hidden rounded-md bg-muted">
                  {project.thumbnailPath ? (
                    <img
                      src={`${derivativeUrl(project.thumbnailPath)}?v=${project.updatedAt}`}
                      alt={`Miniatura de ${project.originalName}`}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center">
                      <Scissors className="h-6 w-6 text-muted-foreground" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={project.name}>
                    {project.name}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatDuration(project.sourceDurationMs)} →{' '}
                    <span className="text-foreground">
                      {formatDuration(project.outputDurationMs)}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {project.activeCutCount}/{project.cutCount} cortes activos
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3"
                    onClick={() => {
                      window.location.hash = `#/projects/${project.id}`;
                    }}
                  >
                    Abrir
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </main>
  );
}