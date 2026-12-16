import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, Copy, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import {
  DEFAULT_HOOK_CARD_SETTINGS,
  PROVIDER_TYPE_LABELS,
  SUGGESTION_TYPES,
  type AIProvider,
  type CreateSuggestionBody,
  type NetworkScope,
  type ProjectDetail,
  type Suggestion,
  type SuggestionType,
} from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StepBadge } from '@/components/ui/step-badge';
import {
  applySuggestion,
  createSuggestion,
  deleteSuggestion,
  getAIProviders,
  getOutputSettings,
  getSuggestions,
  getTranscript,
  rejectSuggestion,
  updateOutputSettings,
} from '@/lib/api';

const TYPE_LABELS: Record<SuggestionType, string> = {
  cuts: 'Cortes',
  hook: 'Gancho',
  clips: 'Clips',
  overlays: 'Overlays',
  translation: 'Traducción',
};

const SCOPE_LABELS: Record<NetworkScope, string> = {
  local: '🟢 Local',
  lan: '🟡 LAN',
  internet: '🔴 Internet',
};

const STATUS_LABELS: Record<Suggestion['status'], string> = {
  proposed: 'Propuesta',
  applied: 'Aplicada',
  rejected: 'Descartada',
};

function formatTime(ms: number): string {
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function SuggestionCard({
  suggestion,
  onApply,
  onReject,
  onDelete,
  onCopy,
  onUseHook,
}: {
  suggestion: Suggestion;
  onApply: (indexes?: number[]) => void;
  onReject: () => void;
  onDelete: () => void;
  onCopy: (text: string) => void;
  onUseHook: (text: string) => void;
}) {
  const itemCount =
    suggestion.type === 'cuts'
      ? suggestion.payload.cuts.length
      : suggestion.type === 'overlays'
        ? suggestion.payload.overlays.length
        : 0;
  const [selected, setSelected] = useState<number[]>(() =>
    Array.from({ length: itemCount }, (_, index) => index),
  );
  const proposed = suggestion.status === 'proposed';

  const toggle = (index: number): void => {
    setSelected((previous) =>
      previous.includes(index)
        ? previous.filter((item) => item !== index)
        : [...previous, index].sort((a, b) => a - b),
    );
  };

  return (
    <li className="space-y-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-accent px-1.5 py-0.5 font-medium">{TYPE_LABELS[suggestion.type]}</span>
        <span
          className={`rounded px-1.5 py-0.5 ${
            suggestion.status === 'applied'
              ? 'bg-ok/15 text-ok'
              : suggestion.status === 'rejected'
                ? 'bg-muted text-muted-foreground'
                : 'bg-primary/10 text-foreground'
          }`}
        >
          {STATUS_LABELS[suggestion.status]}
        </span>
        <span className="text-muted-foreground">
          {suggestion.providerName ?? 'proveedor'} · {suggestion.model ?? '—'} ·{' '}
          {new Date(suggestion.createdAt).toLocaleTimeString('es-ES')}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          {proposed && (suggestion.type === 'hook' || suggestion.type === 'clips' || suggestion.type === 'translation') ? (
            <Button size="sm" variant="outline" onClick={() => onApply()}>
              <Check className="h-3.5 w-3.5" /> Marcar aplicada
            </Button>
          ) : null}
          {proposed ? (
            <Button size="sm" variant="outline" onClick={onReject}>
              <X className="h-3.5 w-3.5" /> Descartar
            </Button>
          ) : null}
          <Button
            size="icon"
            variant="ghost"
            aria-label="Borrar del historial"
            className="h-7 w-7 text-muted-foreground hover:text-fail"
            onClick={onDelete}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {suggestion.type === 'cuts' ? (
        <div className="space-y-1">
          {suggestion.payload.cuts.map((cut, index) => (
            <label key={index} className="flex items-start gap-2">
              {proposed ? (
                <input
                  type="checkbox"
                  checked={selected.includes(index)}
                  onChange={() => toggle(index)}
                />
              ) : null}
              <span>
                <span className="tabular-nums">
                  {formatTime(cut.sourceInMs)} → {formatTime(cut.sourceOutMs)}
                </span>{' '}
                · <strong>{cut.title}</strong> · {cut.reason}{' '}
                <span className="text-muted-foreground">
                  ({Math.round(cut.confidence * 100)} %)
                </span>
              </span>
            </label>
          ))}
          {proposed ? (
            <Button
              size="sm"
              disabled={!selected.length}
              onClick={() => onApply(selected)}
            >
              Aplicar {selected.length} corte{selected.length === 1 ? '' : 's'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {suggestion.type === 'overlays' ? (
        <div className="space-y-1">
          {suggestion.payload.overlays.map((overlay, index) => (
            <label key={index} className="flex items-start gap-2">
              {proposed ? (
                <input
                  type="checkbox"
                  checked={selected.includes(index)}
                  onChange={() => toggle(index)}
                />
              ) : null}
              <span>
                <span className="tabular-nums">
                  {formatTime(overlay.startMs)} → {formatTime(overlay.endMs)}
                </span>{' '}
                · <strong>{overlay.label ?? overlay.kind}</strong> · {overlay.kind}
                {overlay.kind === 'annotation'
                  ? ` · ${overlay.config.shape}`
                  : ` · ${overlay.config.layout}`}
              </span>
            </label>
          ))}
          {proposed ? (
            <Button
              size="sm"
              disabled={!selected.length}
              onClick={() => onApply(selected)}
            >
              Aplicar {selected.length} overlay{selected.length === 1 ? '' : 's'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {suggestion.type === 'hook' ? (
        <div className="space-y-1.5">
          <ul className="list-disc space-y-1 pl-5">
            {suggestion.payload.hooks.map((hook, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2">
                <span>
                  <strong>{hook.text}</strong>{' '}
                  <span className="text-muted-foreground">({hook.style})</span>
                </span>
                <Button size="sm" variant="outline" onClick={() => onUseHook(hook.text)}>
                  Usar como tarjeta
                </Button>
              </li>
            ))}
          </ul>
          {suggestion.payload.closing ? (
            <p>
              Cierre: <strong>{suggestion.payload.closing}</strong>
            </p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onCopy(
                [
                  ...suggestion.payload.hooks.map((hook) => hook.text),
                  ...(suggestion.payload.closing ? [suggestion.payload.closing] : []),
                ].join('\n'),
              )
            }
          >
            <Copy className="h-3.5 w-3.5" /> Copiar
          </Button>
        </div>
      ) : null}

      {suggestion.type === 'clips' ? (
        <div className="space-y-1.5">
          <ul className="space-y-1">
            {suggestion.payload.clips.map((clip, index) => (
              <li key={index}>
                <span className="tabular-nums">
                  {formatTime(clip.startMs)} → {formatTime(clip.endMs)}
                </span>{' '}
                · <strong>{clip.title}</strong> — {clip.hook}{' '}
                <span className="text-muted-foreground">
                  ({clip.reason}, {Math.round(clip.confidence * 100)} %)
                </span>
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onCopy(
                suggestion.payload.clips
                  .map(
                    (clip) =>
                      `${formatTime(clip.startMs)}-${formatTime(clip.endMs)} · ${clip.title}: ${clip.hook}`,
                  )
                  .join('\n'),
              )
            }
          >
            <Copy className="h-3.5 w-3.5" /> Copiar
          </Button>
        </div>
      ) : null}

      {suggestion.type === 'translation' ? (
        <div className="space-y-1.5">
          <p className="text-muted-foreground">Idioma: {suggestion.payload.language}</p>
          <div className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-border/60 bg-background/40 p-2 text-sm">
            {suggestion.payload.text}
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onCopy(suggestion.payload.text)}
          >
            <Copy className="h-3.5 w-3.5" /> Copiar
          </Button>
        </div>
      ) : null}
    </li>
  );
}

interface SuggestionsPanelProps {
  step?: string;
  optional?: boolean;
  projectId: string;
  detail: ProjectDetail;
  onProjectUpdated: (detail: ProjectDetail) => void;
  onMessage: (message: string) => void;
}

export function SuggestionsPanel({
  projectId,
  detail,
  onProjectUpdated,
  onMessage,
  step,
  optional = false,
}: SuggestionsPanelProps) {
  const queryClient = useQueryClient();
  const [providerId, setProviderId] = useState('');
  const [type, setType] = useState<SuggestionType>('cuts');
  const [model, setModel] = useState('');
  const [instructions, setInstructions] = useState('');
  const [language, setLanguage] = useState('inglés');
  const [pendingConfirm, setPendingConfirm] = useState<{
    body: CreateSuggestionBody;
    provider: AIProvider;
  } | null>(null);
  const [rememberConsent, setRememberConsent] = useState(false);

  const providers = useQuery({ queryKey: ['ai-providers'], queryFn: getAIProviders, retry: 1 });
  const suggestions = useQuery({
    queryKey: ['suggestions', projectId],
    queryFn: () => getSuggestions(projectId),
    retry: 1,
  });
  const transcript = useQuery({
    queryKey: ['transcript', detail.videoId],
    queryFn: () => getTranscript(detail.videoId),
    retry: 1,
  });

  const enabled = useMemo(
    () => (providers.data ?? []).filter((provider) => provider.enabled),
    [providers.data],
  );
  const selectedProvider = enabled.find((provider) => provider.id === providerId) ?? null;

  useEffect(() => {
    if (!providerId && enabled[0]) setProviderId(enabled[0].id);
  }, [providerId, enabled]);

  const generate = useMutation({
    mutationFn: (body: CreateSuggestionBody) => createSuggestion(projectId, body),
    onSuccess: (suggestion) => {
      setPendingConfirm(null);
      void queryClient.invalidateQueries({ queryKey: ['suggestions', projectId] });
      onMessage(
        `Sugerencia de ${TYPE_LABELS[suggestion.type].toLowerCase()} guardada como propuesta. Revísala antes de aplicar.`,
      );
    },
    onError: (error: Error & { status?: number; details?: Record<string, unknown> }, variables) => {
      if (error.status === 428 && error.details?.code === 'confirm_internet_required') {
        const provider = enabled.find((item) => item.id === variables.providerId);
        if (provider) {
          setPendingConfirm({ body: variables, provider });
          return;
        }
      }
      onMessage(error.message);
    },
  });

  const apply = useMutation({
    mutationFn: ({ suggestionId, indexes }: { suggestionId: string; indexes?: number[] }) =>
      applySuggestion(projectId, suggestionId, indexes ? { indexes } : {}),
    onSuccess: (result) => {
      if (result.project) onProjectUpdated(result.project);
      void queryClient.invalidateQueries({ queryKey: ['suggestions', projectId] });
      onMessage(
        result.project
          ? 'Sugerencia aplicada: EDL actualizada con una versión nueva.'
          : 'Sugerencia marcada como aplicada (no modifica la EDL).',
      );
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const reject = useMutation({
    mutationFn: (suggestionId: string) => rejectSuggestion(projectId, suggestionId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['suggestions', projectId] });
      onMessage('Sugerencia descartada.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const remove = useMutation({
    mutationFn: (suggestionId: string) => deleteSuggestion(projectId, suggestionId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['suggestions', projectId] });
      onMessage('Sugerencia borrada del historial.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const triggerGenerate = (): void => {
    if (!selectedProvider) {
      onMessage('Configura y activa un proveedor en la página IA.');
      return;
    }
    const body: CreateSuggestionBody = {
      providerId: selectedProvider.id,
      type,
      model: model.trim() || undefined,
      instructions: instructions.trim() || undefined,
      language: type === 'translation' ? language.trim() || undefined : undefined,
      confirmInternet: false,
      rememberConsent: false,
    };
    if (selectedProvider.networkScope === 'internet' && !selectedProvider.allowInternetTranscripts) {
      setRememberConsent(false);
      setPendingConfirm({ body, provider: selectedProvider });
      return;
    }
    generate.mutate(body);
  };

  const confirmSend = (): void => {
    if (!pendingConfirm) return;
    generate.mutate({
      ...pendingConfirm.body,
      confirmInternet: true,
      rememberConsent,
    });
  };

  const hasTranscript = Boolean(transcript.data?.wordCount);
  const list = suggestions.data ?? [];

  const useHookAsCard = async (text: string): Promise<void> => {
    try {
      const current = await getOutputSettings(projectId);
      const saved = await updateOutputSettings(projectId, {
        advanced: {
          ...current.advanced,
          hookCard: { ...DEFAULT_HOOK_CARD_SETTINGS, text },
        },
      });
      queryClient.setQueryData(['output', projectId], saved);
      onMessage('Gancho copiado a la tarjeta de gancho (Composición avanzada).');
    } catch (error) {
      onMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const copyText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      onMessage('Copiado al portapapeles.');
    } catch {
      onMessage('No se pudo copiar automáticamente; selecciona el texto.');
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="h-4 w-4" />
          <StepBadge step={step} label={`Sugerencias IA (${list.length})`} optional={optional} />
        </CardTitle>
        <Button size="sm" variant="outline" onClick={() => (window.location.hash = '#/ai')}>
          <Bot className="h-3.5 w-3.5" /> Proveedores
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 text-xs">
        <div className="space-y-3 rounded-md border border-border bg-background/40 p-3">
          {providers.error ? (
            <p className="text-fail">
              No se pudieron cargar los proveedores:{' '}
              {providers.error instanceof Error ? providers.error.message : String(providers.error)}
            </p>
          ) : null}
          {!enabled.length ? (
            <p className="text-muted-foreground">
              No hay proveedores de IA habilitados. Configúralos en la{' '}
              <a href="#/ai" className="underline hover:text-foreground">
                página IA
              </a>
              .
            </p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Proveedor
                  <select
                    value={providerId}
                    onChange={(event) => {
                      setProviderId(event.target.value);
                      setModel('');
                    }}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  >
                    {enabled.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name} ({SCOPE_LABELS[provider.networkScope]})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Tipo
                  <select
                    value={type}
                    onChange={(event) => setType(event.target.value as SuggestionType)}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  >
                    {SUGGESTION_TYPES.map((item) => (
                      <option key={item} value={item}>
                        {TYPE_LABELS[item]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Modelo
                  <input
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    placeholder={selectedProvider?.defaultModel ?? 'Por defecto del proveedor'}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
                {type === 'translation' ? (
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Idioma destino
                    <input
                      value={language}
                      onChange={(event) => setLanguage(event.target.value)}
                      className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                ) : (
                  <div className="flex items-end">
                    {selectedProvider ? (
                      <span className="rounded-full bg-accent px-2 py-1 text-muted-foreground">
                        {SCOPE_LABELS[selectedProvider.networkScope]} ·{' '}
                        {PROVIDER_TYPE_LABELS[selectedProvider.type as keyof typeof PROVIDER_TYPE_LABELS]}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
              <label className="flex flex-col gap-1 text-muted-foreground">
                Instrucciones opcionales {type === 'translation' && !hasTranscript ? '(texto a traducir si no hay transcripción)' : ''}
                <textarea
                  value={instructions}
                  onChange={(event) => setInstructions(event.target.value)}
                  rows={2}
                  placeholder="Ej.: céntrate en el gancho inicial; tono cercano…"
                  className="w-full rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                />
              </label>
              {type !== 'translation' && transcript.data !== null && transcript.data !== undefined && !hasTranscript ? (
                <p className="text-warn">
                  Este vídeo no tiene transcripción con palabras; transcríbelo antes de pedir
                  sugerencias de cortes/clips/gancho/overlays.
                </p>
              ) : null}
              <Button
                size="sm"
                disabled={generate.isPending || !selectedProvider}
                onClick={triggerGenerate}
              >
                {generate.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {generate.isPending ? 'Generando…' : 'Generar sugerencia'}
              </Button>
            </>
          )}

          {pendingConfirm ? (
            <div className="space-y-2 rounded-md border border-fail/40 bg-fail/10 p-3">
              <p className="text-foreground">
                Se enviará la transcripción y datos del proyecto a{' '}
                <strong>{pendingConfirm.provider.name}</strong> por Internet (
                {pendingConfirm.provider.baseUrl}). ¿Quieres continuar?
              </p>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={rememberConsent}
                  onChange={(event) => setRememberConsent(event.target.checked)}
                />
                No volver a preguntar para este proveedor
              </label>
              <div className="flex gap-2">
                <Button size="sm" disabled={generate.isPending} onClick={confirmSend}>
                  Enviar a Internet
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setPendingConfirm(null)}
                >
                  Cancelar
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {suggestions.isLoading ? (
          <p className="text-muted-foreground">Cargando sugerencias…</p>
        ) : suggestions.error ? (
          <p className="text-fail">
            {suggestions.error instanceof Error ? suggestions.error.message : String(suggestions.error)}
          </p>
        ) : !list.length ? (
          <p className="text-muted-foreground">
            Sin sugerencias todavía. Generar una solo guarda una propuesta: nada cambia en la EDL
            hasta que pulses Aplicar.
          </p>
        ) : (
          <ul className="space-y-3">
            {list.map((suggestion) => (
              <SuggestionCard
                key={suggestion.id}
                suggestion={suggestion}
                onApply={(indexes) => apply.mutate({ suggestionId: suggestion.id, indexes })}
                onReject={() => reject.mutate(suggestion.id)}
                onDelete={() => {
                  if (window.confirm('¿Borrar esta sugerencia del historial?')) {
                    remove.mutate(suggestion.id);
                  }
                }}
                onCopy={(text) => void copyText(text)}
                onUseHook={(text) => void useHookAsCard(text)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
