import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen, Loader2, RefreshCw, Save } from 'lucide-react';
import {
  DEFAULT_WATCH_SETTINGS,
  type WatchImport,
  type WatchSettings,
} from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBytes, getWatchState, updateWatchSettings } from '@/lib/api';

const STATUS_LABELS: Record<WatchImport['status'], string> = {
  ingested: 'Ingerido',
  duplicate: 'Duplicado',
  error: 'Error',
};

export default function Automations() {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState<WatchSettings>({ ...DEFAULT_WATCH_SETTINGS });
  const [hydrated, setHydrated] = useState(false);

  const watch = useQuery({
    queryKey: ['watch'],
    queryFn: getWatchState,
    retry: 1,
    refetchInterval: (query) => {
      const data = query.state.data as Awaited<ReturnType<typeof getWatchState>> | undefined;
      return data?.settings.enabled ? 4000 : false;
    },
  });

  useEffect(() => {
    if (!watch.data || hydrated) return;
    setDraft(watch.data.settings);
    setHydrated(true);
  }, [watch.data, hydrated]);

  const save = useMutation({
    mutationFn: () => updateWatchSettings(draft),
    onSuccess: (state) => {
      queryClient.setQueryData(['watch'], state);
      setMessage(state.settings.enabled ? 'Carpeta vigilada activada.' : 'Carpeta vigilada desactivada.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const refresh = useMutation({
    mutationFn: getWatchState,
    onSuccess: (state) => {
      queryClient.setQueryData(['watch'], state);
      setMessage('Estado actualizado.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const state = watch.data;
  const imports = state?.imports ?? [];

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Automatizaciones</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Carpeta vigilada</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Copia vídeos en la carpeta vigilada y la app los añadirá a la biblioteca, preparará el
          proxy y creará el proyecto automáticamente. El archivo original de la carpeta no se
          mueve ni se borra; la app guarda su propia copia inmutable en uploads.
        </p>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="flex items-center gap-2 text-sm">
            <FolderOpen className="h-4 w-4" /> Carpeta vigilada
          </CardTitle>
          <Button
            size="sm"
            variant="outline"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            {refresh.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refrescar
          </Button>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          {watch.error ? (
            <p className="text-fail">
              No se pudo leer el estado:{' '}
              {watch.error instanceof Error ? watch.error.message : String(watch.error)}
            </p>
          ) : null}
          {state ? (
            <div className="rounded-md border border-border bg-background/40 p-3">
              <p>
                Ruta en el contenedor: <code>{state.watchDir}</code>
              </p>
              <p className="text-muted-foreground">
                En este equipo suele corresponder a <code>~/VideoStudio/watch</code> (según{' '}
                <code>DATA_DIR</code> en <code>.env</code>). Formatos admitidos: mp4, mov, m4v,
                webm, mkv.
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-5">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
              />
              Activar carpeta vigilada
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.createProject}
                onChange={(event) => setDraft({ ...draft, createProject: event.target.checked })}
              />
              Crear proyecto automáticamente
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.prepare}
                onChange={(event) => setDraft({ ...draft, prepare: event.target.checked })}
              />
              Preparar proxy/miniatura/waveform
            </label>
            <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              Guardar ajustes
            </Button>
          </div>
          <p className="text-muted-foreground">
            El watcher espera a que el archivo esté estable (~5 s entre pasadas) antes de
            importarlo. Los duplicados (mismo SHA-256) se registran como duplicado sin volver a
            copiarlos. Desactivada por defecto.
          </p>

          {imports.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="pb-2 font-medium">Hora</th>
                    <th className="pb-2 font-medium">Archivo</th>
                    <th className="pb-2 font-medium">Estado</th>
                    <th className="pb-2 font-medium">Vídeo</th>
                    <th className="pb-2 font-medium">Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {imports.map((item) => (
                    <tr key={item.id} className="border-t border-border/60">
                      <td className="py-1.5 tabular-nums">
                        {new Date(item.createdAt).toLocaleString('es-ES')}
                      </td>
                      <td className="py-1.5">
                        {item.path}
                        <span className="text-muted-foreground"> · {formatBytes(item.sizeBytes)}</span>
                      </td>
                      <td
                        className={`py-1.5 ${
                          item.status === 'ingested'
                            ? 'text-ok'
                            : item.status === 'duplicate'
                              ? 'text-warn'
                              : 'text-fail'
                        }`}
                      >
                        {STATUS_LABELS[item.status]}
                      </td>
                      <td className="py-1.5">
                        {item.videoId ? (
                          <a href="#/videos" className="underline hover:text-foreground" title={item.videoId}>
                            {item.videoId.slice(0, 8)}
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="max-w-80 truncate py-1.5 text-muted-foreground" title={item.error ?? ''}>
                        {item.error ?? ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-muted-foreground">Todavía no se ha importado ningún archivo.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Autoedición por proyecto</CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          La receta de autoedición (silencios, muletillas, subtítulos y export) se configura y
          ejecuta desde cada proyecto, en la tarjeta <strong>Autoedición</strong> del editor.
          Cada ejecución crea versiones en el historial que se pueden restaurar.
        </CardContent>
      </Card>
    </main>
  );
}
