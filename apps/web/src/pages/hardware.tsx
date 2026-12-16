import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, Gauge, RefreshCw, Save } from 'lucide-react';
import type { LaneConfig } from '@videostudio/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { getHardware, probeHardware, updateLanes } from '@/lib/api';

export default function Hardware() {
  const queryClient = useQueryClient();
  const { data, error, isFetching } = useQuery({
    queryKey: ['hardware'],
    queryFn: getHardware,
    refetchInterval: 4000,
    retry: 1,
  });

  const [probing, setProbing] = useState<boolean>(false);
  const probeStart = useRef<number>(0);
  const [lanes, setLanes] = useState<LaneConfig[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (data?.lanes) setLanes(data.lanes);
  }, [data?.lanes]);

  useEffect(() => {
    if (!probing) return;
    const probe = data?.probe;
    if (probe && probe.probedAt >= probeStart.current) setProbing(false);
  }, [data?.probe, probing]);

  const probe = useMutation({
    mutationFn: probeHardware,
    onMutate: () => {
      probeStart.current = Date.now();
      setProbing(true);
      setMessage('Sondeando encoders… tarda unos segundos.');
    },
    onSuccess: () => {
      setMessage('Sondeo lanzado. El resultado aparece en cuanto termina.');
      void queryClient.invalidateQueries({ queryKey: ['hardware'] });
    },
    onError: (mutationError: Error) => {
      setProbing(false);
      setMessage(mutationError.message);
    },
  });

  const save = useMutation({
    mutationFn: updateLanes,
    onSuccess: (updated) => {
      setLanes(updated);
      setMessage('Concurrencia guardada. Se aplica a los próximos trabajos.');
      void queryClient.invalidateQueries({ queryKey: ['hardware'] });
    },
    onError: (mutationError: Error) => setMessage(mutationError.message),
  });

  const latest = data?.probe ?? null;
  const inUse = data?.inUse;

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Hardware</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Encoders y carriles</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Cada prueba codifica un segundo real. Si un encoder no aparece como operativo, el
            planificador no lo usa: cae al siguiente carril.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => probe.mutate()}
          disabled={probing || probe.isPending}
        >
          <RefreshCw className={probing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
          {probing ? 'Sondeando…' : 'Probar hardware'}
        </Button>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      {error ? (
        <Card className="border-fail/40">
          <CardHeader>
            <CardTitle>Sin conexión con la API</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {error instanceof Error ? error.message : String(error)}
          </CardContent>
        </Card>
      ) : null}

      {latest ? (
        <section className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-foreground">GPU NVIDIA</CardTitle>
              <StatusBadge status={latest.gpuName ? 'ok' : 'unknown'} />
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p className="font-medium">{latest.gpuName ?? 'No detectada'}</p>
              <p className="text-xs text-muted-foreground">
                {latest.gpuDriver ? `Driver ${latest.gpuDriver}` : 'Sin nvidia-smi'}
                {latest.gpuMemoryMb ? ` · ${latest.gpuMemoryMb} MB` : ''}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-foreground">FFmpeg</CardTitle>
              <StatusBadge status={latest.ffmpegVersion ? 'ok' : 'unknown'} />
            </CardHeader>
            <CardContent>
              <p className="break-all font-mono text-xs text-muted-foreground">
                {latest.ffmpegVersion ?? '—'}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-foreground">Encoders operativos</CardTitle>
              <Gauge className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-semibold">
                {latest.summary.ok}
                <span className="text-base font-normal text-muted-foreground">
                  /{latest.summary.total}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                Sondeo de {new Date(latest.probedAt).toLocaleString('es-ES')} ·{' '}
                {latest.summary.elapsedSeconds} s
              </p>
            </CardContent>
          </Card>
        </section>
      ) : (
        <Card>
          <CardContent className="pt-5 text-sm text-muted-foreground">
            Todavía no hay sondeo. Pulsa <strong>Probar hardware</strong> (o ejecuta{' '}
            <code className="font-mono text-foreground">make check-gpu</code>) para detectar qué
            encoders funcionan de verdad.
          </CardContent>
        </Card>
      )}

      <section className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader className="flex-row items-center gap-2">
            <Cpu className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-foreground">Último sondeo</CardTitle>
            {isFetching ? (
              <span className="ml-auto text-xs text-muted-foreground">actualizando…</span>
            ) : null}
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Encoder</th>
                  <th className="py-2 pr-4 font-medium">Carril</th>
                  <th className="py-2 pr-4 font-medium">Nodo</th>
                  <th className="py-2 font-medium">Estado</th>
                </tr>
              </thead>
              <tbody>
                {(latest?.encoders ?? []).map((encoder) => (
                  <tr key={`${encoder.encoder}@${encoder.device}`} className="border-t border-border/60">
                    <td className="py-2 pr-4 font-mono text-xs">{encoder.encoder}</td>
                    <td className="py-2 pr-4 text-xs uppercase text-muted-foreground">
                      {encoder.lane}
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs text-muted-foreground">
                      {encoder.device || '—'}
                    </td>
                    <td className="py-2">
                      <StatusBadge status={encoder.status === 'ok' ? 'ok' : 'fail'} />
                      {encoder.error ? (
                        <p className="mt-1 max-w-md truncate text-xs text-fail" title={encoder.error}>
                          {encoder.error}
                        </p>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {!latest?.encoders.length ? (
                  <tr>
                    <td colSpan={4} className="py-3 text-sm text-muted-foreground">
                      Sin datos. Ejecuta un sondeo.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">Carriles</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {lanes.map((lane) => (
              <div key={lane.lane} className="flex items-center gap-3 border-t border-border/60 pt-3 first:border-0 first:pt-0">
                <label className="flex flex-1 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-current"
                    checked={lane.enabled}
                    onChange={(event) =>
                      setLanes((current) =>
                        current.map((item) =>
                          item.lane === lane.lane
                            ? { ...item, enabled: event.target.checked }
                            : item,
                        ),
                      )
                    }
                  />
                  <span className="font-mono text-xs uppercase">{lane.lane}</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  concurrencia
                  <input
                    type="number"
                    min={0}
                    max={8}
                    value={lane.concurrency}
                    onChange={(event) =>
                      setLanes((current) =>
                        current.map((item) =>
                          item.lane === lane.lane
                            ? { ...item, concurrency: Number(event.target.value) }
                            : item,
                        ),
                      )
                    }
                    className="w-16 rounded-md border border-input bg-transparent px-2 py-1 text-sm text-foreground"
                  />
                </label>
                <span className="w-14 text-right text-xs text-muted-foreground">
                  {inUse?.[lane.lane] ?? 0} en uso
                </span>
              </div>
            ))}
            <Button
              size="sm"
              variant="outline"
              className="mt-2 w-full"
              onClick={() => save.mutate(lanes)}
              disabled={save.isPending || !lanes.length}
            >
              <Save className="h-4 w-4" />
              Guardar carriles
            </Button>
            <p className="text-xs text-muted-foreground">
              Los cambios se aplican a los próximos trabajos, no a los que ya están en marcha.
            </p>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}