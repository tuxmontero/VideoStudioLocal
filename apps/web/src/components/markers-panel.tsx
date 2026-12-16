import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Plus, Scissors, Trash2 } from 'lucide-react';
import type { Marker, ProjectDetail } from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StepBadge } from '@/components/ui/step-badge';
import {
  createMarker,
  cutFromMarker,
  deleteMarker,
  getMarkers,
  updateMarker,
} from '@/lib/api';

const KIND_LABELS: Record<Marker['kind'], string> = {
  retake: 'Toma falsa',
  note: 'Nota',
  highlight: 'Momento bueno',
};

function formatTime(ms: number): string {
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

interface MarkersPanelProps {
  projectId: string;
  videoId: string;
  currentMs: number;
  onSeek: (sourceMs: number) => void;
  onProjectUpdated: (detail: ProjectDetail) => void;
  onMessage: (message: string) => void;
  step?: string;
  optional?: boolean;
}

export function MarkersPanel({
  projectId,
  videoId,
  currentMs,
  onSeek,
  onProjectUpdated,
  onMessage,
  step,
  optional = false,
}: MarkersPanelProps) {
  const queryClient = useQueryClient();
  const markers = useQuery({
    queryKey: ['markers', videoId],
    queryFn: () => getMarkers(videoId),
    retry: 1,
  });

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['markers', videoId] });
  };

  const addNote = useMutation({
    mutationFn: () => {
      const note = window.prompt('Nota para este instante:', '');
      if (note === null) return Promise.resolve(null);
      return createMarker(videoId, {
        kind: 'note',
        timeMs: Math.max(0, Math.round(currentMs)),
        note: note.trim() || null,
      });
    },
    onSuccess: (marker) => {
      if (!marker) return;
      invalidate();
      onMessage('Nota añadida.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const editNote = useMutation({
    mutationFn: (marker: Marker) => {
      const note = window.prompt('Editar nota:', marker.note ?? '');
      if (note === null) return Promise.resolve(null);
      return updateMarker(marker.id, { note: note.trim() || null });
    },
    onSuccess: (marker) => {
      if (!marker) return;
      invalidate();
      onMessage('Nota actualizada.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteMarker(id),
    onSuccess: () => {
      invalidate();
      onMessage('Marcador borrado (los cortes existentes no se tocan).');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const cut = useMutation({
    mutationFn: (marker: Marker) => cutFromMarker(projectId, marker.id),
    onSuccess: (next) => {
      onProjectUpdated(next);
      onMessage('Toma falsa convertida en corte retake (versión nueva).');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const list = markers.data ?? [];

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Bookmark className="h-4 w-4" />
          <StepBadge step={step} label={`Marcadores (${list.length})`} optional={optional} />
        </CardTitle>
        <Button size="sm" variant="outline" disabled={addNote.isPending} onClick={() => addNote.mutate()}>
          <Plus className="h-3.5 w-3.5" /> Nota en esta posición
        </Button>
      </CardHeader>
      <CardContent className="text-xs">
        {markers.isLoading ? (
          <p className="text-muted-foreground">Cargando marcadores…</p>
        ) : markers.error ? (
          <p className="text-fail">
            {markers.error instanceof Error ? markers.error.message : String(markers.error)}
          </p>
        ) : !list.length ? (
          <p className="text-muted-foreground">
            Sin marcadores. Se crean al grabar con M (toma falsa) y N (nota), o con «Nota en esta
            posición».
          </p>
        ) : (
          <ul className="divide-y divide-border/60">
            {list.map((marker) => (
              <li key={marker.id} className="flex flex-wrap items-center gap-2 py-2">
                <span
                  className={`w-24 rounded px-1.5 py-0.5 text-center ${
                    marker.kind === 'retake' ? 'bg-warn/20 text-warn' : 'bg-accent text-muted-foreground'
                  }`}
                >
                  {KIND_LABELS[marker.kind]}
                </span>
                <button
                  type="button"
                  className="tabular-nums hover:underline"
                  onClick={() => onSeek(marker.timeMs)}
                >
                  {formatTime(marker.timeMs)}
                  {marker.endMs !== null ? ` → ${formatTime(marker.endMs)}` : ''}
                </button>
                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={marker.note ?? ''}>
                  {marker.note ?? ''}
                </span>
                <Button size="sm" variant="ghost" onClick={() => editNote.mutate(marker)}>
                  Nota
                </Button>
                {marker.kind === 'retake' && marker.endMs !== null ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cut.isPending}
                    onClick={() => cut.mutate(marker)}
                  >
                    <Scissors className="h-3.5 w-3.5" /> Cortar toma
                  </Button>
                ) : null}
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Borrar marcador"
                  className="h-7 w-7 text-muted-foreground hover:text-fail"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm('¿Borrar este marcador?')) remove.mutate(marker.id);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
