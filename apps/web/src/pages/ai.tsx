import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  CheckCircle2,
  Loader2,
  Play,
  Plus,
  Save,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  AI_PROVIDER_TYPES,
  DEFAULT_BASE_URLS,
  OPENROUTER_BASE_URL,
  PROVIDER_TYPE_LABELS,
  type AIProvider,
  type AIProviderType,
  type CreateProviderBody,
  type NetworkScope,
  type ProviderTestResult,
} from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  createAIProvider,
  deleteAIProvider,
  getAIProviderModels,
  getAIProviders,
  streamAIChat,
  testAIProvider,
  updateAIProvider,
} from '@/lib/api';

const SCOPE_STYLES: Record<NetworkScope, { label: string; className: string }> = {
  local: { label: '🟢 Local', className: 'bg-ok/15 text-ok' },
  lan: { label: '🟡 LAN', className: 'bg-warn/15 text-warn' },
  internet: { label: '🔴 Internet', className: 'bg-fail/15 text-fail' },
};

function ScopeBadge({ scope }: { scope: NetworkScope }) {
  const style = SCOPE_STYLES[scope];
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${style.className}`}>
      {style.label}
    </span>
  );
}

interface FormState {
  name: string;
  type: AIProviderType;
  baseUrl: string;
  apiKey: string;
  clearKey: boolean;
  defaultModel: string;
  contextTokens: number;
  timeoutMs: number;
  enabled: boolean;
  allowInternetTranscripts: boolean;
}

const emptyForm = (): FormState => ({
  name: '',
  type: 'ollama',
  baseUrl: DEFAULT_BASE_URLS.ollama ?? '',
  apiKey: '',
  clearKey: false,
  defaultModel: '',
  contextTokens: 8192,
  timeoutMs: 120000,
  enabled: true,
  allowInternetTranscripts: false,
});

export default function AI() {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [loadingModelsId, setLoadingModelsId] = useState<string | null>(null);

  const [chatProviderId, setChatProviderId] = useState('');
  const [chatModel, setChatModel] = useState('');
  const [chatPrompt, setChatPrompt] = useState('');
  const [chatOutput, setChatOutput] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatStreaming, setChatStreaming] = useState(false);
  const [confirmInternet, setConfirmInternet] = useState(false);
  const [rememberConsent, setRememberConsent] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const providers = useQuery({
    queryKey: ['ai-providers'],
    queryFn: getAIProviders,
    retry: 1,
  });

  const providerList = useMemo(() => providers.data ?? [], [providers.data]);
  const enabledProviders = providerList.filter((provider) => provider.enabled);
  const selectedChatProvider = providerList.find((provider) => provider.id === chatProviderId) ?? null;

  useEffect(() => {
    if (!chatProviderId && enabledProviders[0]) setChatProviderId(enabledProviders[0].id);
  }, [chatProviderId, enabledProviders]);

  useEffect(() => {
    if (!selectedChatProvider) return;
    if (!chatModel) setChatModel(selectedChatProvider.defaultModel ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatProviderId]);

  const save = useMutation({
    mutationFn: async () => {
      const name = form.name.trim();
      if (!name) throw new Error('Indica un nombre para el proveedor.');
      if (editingId) {
        const patch: Record<string, unknown> = {
          name,
          defaultModel: form.defaultModel.trim() || null,
          contextTokens: form.contextTokens,
          timeoutMs: form.timeoutMs,
          enabled: form.enabled,
          allowInternetTranscripts: form.allowInternetTranscripts,
        };
        if (form.type !== 'openrouter') patch.baseUrl = form.baseUrl;
        if (form.apiKey.trim()) patch.apiKey = form.apiKey.trim();
        else if (form.clearKey) patch.apiKey = null;
        return updateAIProvider(editingId, patch);
      }
      const body: CreateProviderBody = {
        name,
        type: form.type,
        baseUrl: form.type === 'openrouter' ? undefined : form.baseUrl.trim() || undefined,
        apiKey: form.apiKey.trim() || null,
        defaultModel: form.defaultModel.trim() || null,
        contextTokens: form.contextTokens,
        timeoutMs: form.timeoutMs,
        enabled: form.enabled,
        allowInternetTranscripts: form.allowInternetTranscripts,
      };
      return createAIProvider(body);
    },
    onSuccess: (provider) => {
      setMessage(`Proveedor «${provider.name}» guardado.`);
      setFormOpen(false);
      setEditingId(null);
      setForm(emptyForm());
      void queryClient.invalidateQueries({ queryKey: ['ai-providers'] });
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteAIProvider(id),
    onSuccess: () => {
      setMessage('Proveedor borrado.');
      void queryClient.invalidateQueries({ queryKey: ['ai-providers'] });
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const toggleConsent = useMutation({
    mutationFn: ({ id, allow }: { id: string; allow: boolean }) =>
      updateAIProvider(id, { allowInternetTranscripts: allow }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['ai-providers'] }),
    onError: (error: Error) => setMessage(error.message),
  });

  const startEdit = (provider: AIProvider): void => {
    setEditingId(provider.id);
    setForm({
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl,
      apiKey: '',
      clearKey: false,
      defaultModel: provider.defaultModel ?? '',
      contextTokens: provider.contextTokens,
      timeoutMs: provider.timeoutMs,
      enabled: provider.enabled,
      allowInternetTranscripts: provider.allowInternetTranscripts,
    });
    setFormOpen(true);
  };

  const changeType = (type: AIProviderType): void => {
    setForm((previous) => ({
      ...previous,
      type,
      baseUrl:
        type === 'openrouter'
          ? OPENROUTER_BASE_URL
          : DEFAULT_BASE_URLS[type] ?? (previous.type === type ? previous.baseUrl : ''),
    }));
  };

  const runTest = async (id: string): Promise<void> => {
    setTestingId(id);
    try {
      const result = await testAIProvider(id);
      setTestResults((previous) => ({ ...previous, [id]: result }));
      if (result.models.length) setModels((previous) => ({ ...previous, [id]: result.models }));
      setMessage(result.ok ? 'Conexión correcta.' : `Fallo de conexión: ${result.error ?? 'error'}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setTestingId(null);
    }
  };

  const loadModels = async (id: string): Promise<void> => {
    setLoadingModelsId(id);
    try {
      const list = await getAIProviderModels(id);
      setModels((previous) => ({ ...previous, [id]: list }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingModelsId(null);
    }
  };

  const sendChat = async (): Promise<void> => {
    setChatError(null);
    if (!selectedChatProvider) {
      setChatError('Elige un proveedor habilitado.');
      return;
    }
    if (!chatPrompt.trim()) {
      setChatError('Escribe un mensaje.');
      return;
    }
    if (
      selectedChatProvider.networkScope === 'internet' &&
      !selectedChatProvider.allowInternetTranscripts &&
      !confirmInternet
    ) {
      setChatError('Este proveedor usa Internet: marca la casilla de confirmación antes de enviar.');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setChatStreaming(true);
    setChatOutput('');
    try {
      await streamAIChat(
        selectedChatProvider.id,
        {
          messages: [{ role: 'user', content: chatPrompt.trim() }],
          model: chatModel.trim() || undefined,
          confirmInternet,
          rememberConsent,
        },
        (event) => {
          if (event.type === 'delta') {
            setChatOutput((previous) => previous + event.text);
          } else if (event.type === 'error') {
            setChatError(event.error);
          }
        },
        controller.signal,
      );
      if (rememberConsent && confirmInternet) {
        void queryClient.invalidateQueries({ queryKey: ['ai-providers'] });
      }
    } catch (error) {
      if ((error as { name?: string }).name === 'AbortError') {
        setMessage('Chat cancelado.');
      } else {
        setChatError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setChatStreaming(false);
      abortRef.current = null;
    }
  };

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">IA</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Proveedores y sugerencias</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Proveedores OpenAI-compatible (Ollama y llama.cpp locales incluidos). Las claves se
          guardan cifradas en local y nunca se muestran completas. Enviar contenido a un
          proveedor de Internet exige confirmación explícita.
        </p>
      </header>

      {message ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-sm">Proveedores ({providerList.length})</CardTitle>
          <Button
            size="sm"
            onClick={() => {
              setEditingId(null);
              setForm(emptyForm());
              setFormOpen(true);
            }}
          >
            <Plus className="h-4 w-4" /> Nuevo proveedor
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {providers.isLoading ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Cargando proveedores…
            </p>
          ) : providers.error ? (
            <p className="text-fail">
              No se pudieron cargar los proveedores:{' '}
              {providers.error instanceof Error ? providers.error.message : String(providers.error)}
            </p>
          ) : !providerList.length ? (
            <p className="text-muted-foreground">
              Sin proveedores configurados. Añade Ollama/llama.cpp en local o un proveedor
              OpenAI-compatible.
            </p>
          ) : (
            <ul className="space-y-3">
              {providerList.map((provider) => {
                const result = testResults[provider.id];
                const modelList = models[provider.id];
                return (
                  <li key={provider.id} className="rounded-md border border-border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{provider.name}</span>
                      <span className="rounded bg-accent px-1.5 py-0.5 text-muted-foreground">
                        {PROVIDER_TYPE_LABELS[provider.type]}
                      </span>
                      <ScopeBadge scope={provider.networkScope} />
                      <span className="text-muted-foreground">
                        {provider.baseUrl}
                      </span>
                      {!provider.enabled ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                          desactivado
                        </span>
                      ) : null}
                      <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={testingId === provider.id}
                          onClick={() => void runTest(provider.id)}
                        >
                          {testingId === provider.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          Probar conexión
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={loadingModelsId === provider.id}
                          onClick={() => void loadModels(provider.id)}
                        >
                          {loadingModelsId === provider.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Bot className="h-3.5 w-3.5" />
                          )}
                          Ver modelos
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => startEdit(provider)}>
                          Editar
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label="Borrar proveedor"
                          className="h-7 w-7 text-muted-foreground hover:text-fail"
                          disabled={remove.isPending}
                          onClick={() => {
                            if (window.confirm(`¿Borrar el proveedor «${provider.name}»?`)) {
                              remove.mutate(provider.id);
                            }
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                      <span>
                        Modelo: {provider.defaultModel ?? '—'} · contexto{' '}
                        {provider.contextTokens} · timeout {provider.timeoutMs / 1000} s
                      </span>
                      <span>Clave: {provider.hasKey ? provider.keyMasked : 'sin clave'}</span>
                      {provider.networkScope === 'internet' ? (
                        <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
                          <input
                            type="checkbox"
                            checked={provider.allowInternetTranscripts}
                            onChange={(event) =>
                              toggleConsent.mutate({
                                id: provider.id,
                                allow: event.target.checked,
                              })
                            }
                          />
                          Enviar transcripciones a Internet sin preguntar
                        </label>
                      ) : null}
                    </div>
                    {result ? (
                      <div
                        className={`mt-2 flex items-start gap-1.5 ${
                          result.ok ? 'text-ok' : 'text-fail'
                        }`}
                      >
                        {result.ok ? (
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>
                          {result.ok
                            ? `Conexión OK · ${result.latencyMs} ms · ${result.models.length} modelos · chat mínimo OK`
                            : `Fallo · ${result.latencyMs} ms · ${result.error ?? 'error desconocido'}`}
                        </span>
                      </div>
                    ) : null}
                    {modelList && modelList.length ? (
                      <details className="mt-1 text-muted-foreground">
                        <summary className="cursor-pointer">Modelos ({modelList.length})</summary>
                        <p className="mt-1 break-all">{modelList.join(', ')}</p>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          {formOpen ? (
            <div className="space-y-3 rounded-md border border-border bg-background/40 p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium">
                  {editingId ? 'Editar proveedor' : 'Nuevo proveedor'}
                </span>
                <Button size="sm" variant="ghost" onClick={() => setFormOpen(false)}>
                  Cancelar
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Nombre
                  <input
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                    placeholder="Ollama local"
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Tipo
                  <select
                    value={form.type}
                    disabled={Boolean(editingId)}
                    onChange={(event) => changeType(event.target.value as AIProviderType)}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  >
                    {AI_PROVIDER_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {PROVIDER_TYPE_LABELS[type]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground sm:col-span-2">
                  URL base
                  <input
                    value={form.baseUrl}
                    disabled={form.type === 'openrouter'}
                    onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
                    placeholder={
                      form.type === 'custom' || form.type === 'opencode'
                        ? 'http://localhost:1234/v1'
                        : DEFAULT_BASE_URLS[form.type] ?? ''
                    }
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground disabled:opacity-60"
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Clave API {editingId ? '(vacío = conservar)' : ''}
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={form.apiKey}
                    onChange={(event) => setForm({ ...form, apiKey: event.target.value, clearKey: false })}
                    placeholder={form.type === 'openrouter' ? 'Obligatoria' : 'Opcional en local'}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Modelo por defecto
                  <input
                    value={form.defaultModel}
                    onChange={(event) => setForm({ ...form, defaultModel: event.target.value })}
                    placeholder="small / llama3.1:8b…"
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Contexto (tokens)
                  <input
                    type="number"
                    min={512}
                    max={131072}
                    step={512}
                    value={form.contextTokens}
                    onChange={(event) =>
                      setForm({ ...form, contextTokens: Number(event.target.value) })
                    }
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Timeout (ms)
                  <input
                    type="number"
                    min={10000}
                    max={600000}
                    step={5000}
                    value={form.timeoutMs}
                    onChange={(event) => setForm({ ...form, timeoutMs: Number(event.target.value) })}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
                  />
                  Activado
                </label>
                {editingId ? (
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={form.clearKey}
                      onChange={(event) => setForm({ ...form, clearKey: event.target.checked })}
                    />
                    Borrar clave guardada
                  </label>
                ) : null}
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.allowInternetTranscripts}
                    onChange={(event) =>
                      setForm({ ...form, allowInternetTranscripts: event.target.checked })
                    }
                  />
                  Permitir Internet sin confirmar (solo si es de confianza)
                </label>
              </div>
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Guardar proveedor
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Chat de prueba (SSE, cancelable)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {!enabledProviders.length ? (
            <p className="text-muted-foreground">
              Activa un proveedor para probar el chat en streaming.
            </p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Proveedor
                  <select
                    value={chatProviderId}
                    onChange={(event) => {
                      setChatProviderId(event.target.value);
                      setChatModel('');
                    }}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  >
                    {enabledProviders.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name} ({SCOPE_STYLES[provider.networkScope].label})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Modelo
                  <input
                    value={chatModel}
                    onChange={(event) => setChatModel(event.target.value)}
                    placeholder={selectedChatProvider?.defaultModel ?? 'Indica un modelo'}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  />
                </label>
              </div>
              {selectedChatProvider ? (
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  <ScopeBadge scope={selectedChatProvider.networkScope} />
                  <span>{selectedChatProvider.baseUrl}</span>
                </div>
              ) : null}
              {selectedChatProvider?.networkScope === 'internet' &&
              !selectedChatProvider.allowInternetTranscripts ? (
                <div className="flex flex-wrap items-center gap-4 rounded-md border border-fail/40 bg-fail/10 p-2">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={confirmInternet}
                      onChange={(event) => setConfirmInternet(event.target.checked)}
                    />
                    Confirmo enviar este texto a un proveedor de Internet
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={rememberConsent}
                      onChange={(event) => setRememberConsent(event.target.checked)}
                    />
                    No volver a preguntar para este proveedor
                  </label>
                </div>
              ) : null}
              <textarea
                value={chatPrompt}
                onChange={(event) => setChatPrompt(event.target.value)}
                rows={3}
                placeholder="Escribe un prompt de prueba…"
                className="w-full rounded-md border border-input bg-transparent px-2 py-1.5 text-sm text-foreground"
              />
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={chatStreaming} onClick={() => void sendChat()}>
                  {chatStreaming ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  Enviar
                </Button>
                {chatStreaming ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-fail"
                    onClick={() => abortRef.current?.abort()}
                  >
                    <Square className="h-3.5 w-3.5" /> Cancelar
                  </Button>
                ) : null}
              </div>
              {chatError ? <p className="text-fail">{chatError}</p> : null}
              {chatOutput ? (
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background/40 p-3 text-sm">
                  {chatOutput}
                </pre>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
