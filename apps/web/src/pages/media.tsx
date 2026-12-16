import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image as ImageIcon, Loader2, Trash2, Upload, Video } from 'lucide-react';
import { mediaPathToUrl, type MediaAsset } from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  deleteMediaAsset,
  formatBytes,
  formatDuration,
  getMediaAssets,
  uploadMediaAsset,
} from '@/lib/api';

const KIND_LABELS: Record<MediaAsset['kind'], string> = {
  image: 'Imagen',
  video: 'Vídeo',
};

export default function Media() {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string | null>(null);

  const assets = useQuery({
    queryKey: ['media'],
    queryFn: () => getMediaAssets(1, 200),
    retry: 1,
  });

  const upload = useMutation({
    mutationFn: (file: File) => uploadMediaAsset(file),
    onSuccess: (asset) => {
      setMessage(`«${asset.originalName}» añadido a la biblioteca.`);
      void queryClient.invalidateQueries({ queryKey: ['media'] });
      if (fileRef.current) fileRef.current.value = '';
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteMediaAsset(id),
    onSuccess: () => {
      setMessage('Medio borrado.');
      void queryClient.invalidateQueries({ queryKey: ['media'] });
    },
    onError: (error: Error) => setMessage(error.message),
  });

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Medios</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Biblioteca de medios</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Imágenes y clips para usar como overlays en los proyectos. Se validan con ffprobe y se
          guardan en <code>media/library/</code>; nada sale de esta máquina.
        </p>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-foreground">Añadir medio</CardTitle>
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.m4v,.webm"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) upload.mutate(file);
              }}
            />
            <Button size="sm" disabled={upload.isPending} onClick={() => fileRef.current?.click()}>
              {upload.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              {upload.isPending ? 'Subiendo…' : 'Subir imagen o clip'}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground">
            Formatos: png, jpg, jpeg, webp, gif, mp4, mov, m4v y webm. Máximo 200 MB por medio. Los
            duplicados (mismo SHA-256) se rechazan.
          </p>
        </CardContent>
      </Card>

      {assets.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Cargando medios…
        </p>
      ) : assets.error ? (
        <Card className="border-fail/40">
          <CardHeader>
            <CardTitle>No se pudo cargar la biblioteca</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {assets.error instanceof Error ? assets.error.message : String(assets.error)}
          </CardContent>
        </Card>
      ) : !assets.data?.data.length ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            La biblioteca está vacía. Sube una imagen o un clip para usarlo como overlay.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {assets.data.data.map((asset) => (
            <Card key={asset.id} className="overflow-hidden">
              <div className="flex aspect-video items-center justify-center bg-black/40">
                <img
                  src={mediaPathToUrl(asset.thumbPath)}
                  alt={asset.originalName}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
              <CardContent className="space-y-1.5 p-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium" title={asset.originalName}>
                      {asset.originalName}
                    </p>
                    <p className="flex items-center gap-1 text-muted-foreground">
                      {asset.kind === 'image' ? (
                        <ImageIcon className="h-3 w-3" />
                      ) : (
                        <Video className="h-3 w-3" />
                      )}
                      {KIND_LABELS[asset.kind]} · {asset.width}×{asset.height}
                      {asset.durationMs !== null ? ` · ${formatDuration(asset.durationMs)}` : ''}
                    </p>
                    <p className="text-muted-foreground">{formatBytes(asset.sizeBytes)}</p>
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Borrar medio"
                    className="h-7 w-7 shrink-0 text-muted-foreground hover:text-fail"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm(`¿Borrar «${asset.originalName}» de la biblioteca?`)) {
                        remove.mutate(asset.id);
                      }
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </main>
  );
}
