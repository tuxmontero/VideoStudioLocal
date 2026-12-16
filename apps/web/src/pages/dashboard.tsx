import { useQuery } from '@tanstack/react-query';
import { HealthResponseSchema, type HealthResponse } from '@videostudio/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Activity, Cpu, Database, Film, RefreshCw, Waves } from 'lucide-react';

async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch('/api/health');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return HealthResponseSchema.parse(await response.json());
}

const CHECKS = [
  { key: 'database', title: 'Base de datos', icon: Database },
  { key: 'ffmpeg', title: 'FFmpeg', icon: Film },
  { key: 'dataDir', title: 'Directorio de datos', icon: Cpu },
  { key: 'whisper', title: 'Transcripción (whisper)', icon: Waves },
] as const;

export default function Dashboard() {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    refetchInterval: 15_000,
    retry: 1,
  });

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-12">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Video Studio</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Estado del sistema</h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">
            Instancia local. Nada sale de tu máquina salvo que configures un proveedor de IA externo.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw className={isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
          Actualizar
        </Button>
      </header>

      {error ? (
        <Card className="border-fail/40">
          <CardHeader>
            <CardTitle>Sin conexión con la API</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {error instanceof Error ? error.message : String(error)} — comprueba que el contenedor{' '}
            <code className="font-mono text-foreground">app</code> esté levantado con{' '}
            <code className="font-mono text-foreground">make up</code>.
          </CardContent>
        </Card>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2">
        {CHECKS.map(({ key, title, icon: Icon }) => {
          const check = data?.checks[key];
          return (
            <Card key={key}>
              <CardHeader className="flex-row items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  <CardTitle className="text-foreground">{title}</CardTitle>
                </div>
                <StatusBadge status={check?.status ?? 'unknown'} />
              </CardHeader>
              <CardContent>
                <p className="break-all font-mono text-xs text-muted-foreground">
                  {check?.detail ?? '—'}
                </p>
                {check?.error ? (
                  <p className="mt-2 text-xs text-fail">{check.error}</p>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center gap-2">
            <Activity className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-foreground">Fase actual</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>
              <span className="text-foreground">F1</span> · hardware, planificador de encoders,
              subida y proxies.
            </p>
            <p className="text-xs">
              Siguiente: proyectos, EDL, detección de silencios y cola de trabajos completa (F2).
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center gap-2">
            <Film className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-foreground">Comprobaciones del host</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 font-mono text-xs text-muted-foreground">
            <p>make host-check&nbsp;&nbsp;# driver, toolkit, /dev/dri</p>
            <p>make check-gpu&nbsp;&nbsp;&nbsp;# NVENC / QSV / VAAPI reales</p>
            <p>docker compose ps&nbsp;&nbsp;# servicios</p>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}