import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Layers, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import {
  ANNOTATION_SHAPES,
  DEFAULT_ANNOTATION_CONFIG,
  DEFAULT_MEDIA_OVERLAY_CONFIG,
  OVERLAY_ANIMATIONS,
  OVERLAY_CORNERS,
  OVERLAY_LAYOUTS,
  type AnnotationConfig,
  type MediaAsset,
  type MediaOverlayConfig,
  type OverlayAnchorInput,
  type OverlayRecord,
  type ProjectDetail,
  type UpdateOverlayBody,
} from '@videostudio/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StepBadge } from '@/components/ui/step-badge';
import {
  createOverlay,
  deleteOverlay,
  getMediaAssets,
  getTranscript,
  updateOverlay,
} from '@/lib/api';

const LAYOUT_LABELS: Record<MediaOverlayConfig['layout'], string> = {
  fullscreen: 'Pantalla completa',
  pip: 'PiP (esquina)',
  split_top: 'Split arriba',
  split_bottom: 'Split abajo',
  free: 'Libre (rect)',
};

const SHAPE_LABELS: Record<AnnotationConfig['shape'], string> = {
  arrow: 'Flecha',
  circle: 'Círculo',
  rectangle: 'Rectángulo',
  underline: 'Subrayado',
  highlight: 'Resaltado',
};

const REASON_LABELS: Record<string, string> = {
  anchor_cut: 'el corte eliminó su ventana',
  media_missing: 'el medio ya no existe',
  anchor_missing: 'el ancla no se pudo resolver',
};

function formatTime(ms: number): string {
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

interface OverlayPanelProps {
  projectId: string;
  videoId: string;
  detail: ProjectDetail;
  currentMs: number;
  onProjectUpdated: (detail: ProjectDetail) => void;
  onMessage: (message: string) => void;
  step?: string;
  optional?: boolean;
}

interface DraftState {
  editingId: string | null;
  newKind: 'media' | 'annotation';
  mediaId: string;
  label: string;
  anchorKind: 'time' | 'words';
  startSec: number;
  endSec: number;
  wordStartIdx: number;
  wordEndIdx: number;
  mediaConfig: MediaOverlayConfig;
  annotationConfig: AnnotationConfig;
}

const initialDraft = (currentMs: number): DraftState => {
  const startMs = Math.max(0, Math.round(currentMs / 100) * 100);
  return {
    editingId: null,
    newKind: 'media',
    mediaId: '',
    label: '',
    anchorKind: 'time',
    startSec: startMs / 1000,
    endSec: (startMs + 3000) / 1000,
    wordStartIdx: 0,
    wordEndIdx: 0,
    mediaConfig: { ...DEFAULT_MEDIA_OVERLAY_CONFIG },
    annotationConfig: {
      ...DEFAULT_ANNOTATION_CONFIG,
      geometry: { ...DEFAULT_ANNOTATION_CONFIG.geometry },
    },
  };
};

export function OverlayPanel({
  projectId,
  videoId,
  detail,
  currentMs,
  onProjectUpdated,
  onMessage,
  step,
  optional = false,
}: OverlayPanelProps) {
  const [draft, setDraft] = useState<DraftState>(() => initialDraft(currentMs));
  const [formOpen, setFormOpen] = useState(false);

  const mediaQuery = useQuery({
    queryKey: ['media'],
    queryFn: () => getMediaAssets(1, 200),
    retry: 1,
  });
  const transcriptQuery = useQuery({
    queryKey: ['transcript', videoId],
    queryFn: () => getTranscript(videoId),
    retry: 1,
  });

  // Si no hay medio seleccionado en un borrador nuevo, se elige el primero.
  useEffect(() => {
    if (!formOpen || draft.editingId || draft.mediaId) return;
    const first = mediaQuery.data?.data[0];
    if (first) setDraft((prev) => ({ ...prev, mediaId: first.id }));
  }, [formOpen, draft.editingId, draft.mediaId, mediaQuery.data]);

  // Al cambiar el ancla a palabras, acotar a la primera/última palabra si procede.
  useEffect(() => {
    if (!formOpen || draft.anchorKind !== 'words') return;
    const words = transcriptQuery.data?.words ?? [];
    if (!words.length) return;
    if (!words.some((word) => word.idx === draft.wordStartIdx)) {
      setDraft((prev) => ({
        ...prev,
        wordStartIdx: words[0]?.idx ?? 0,
        wordEndIdx: words[words.length - 1]?.idx ?? 0,
      }));
    }
  }, [formOpen, draft.anchorKind, draft.wordStartIdx, transcriptQuery.data]);

  const assets = mediaQuery.data?.data ?? [];
  const selectedAsset = useMemo(
    () => assets.find((asset) => asset.id === draft.mediaId) ?? null,
    [assets, draft.mediaId],
  );
  const words = transcriptQuery.data?.words ?? [];
  const editing = draft.editingId
    ? detail.overlays.find((overlay) => overlay.id === draft.editingId) ?? null
    : null;
  const formKind: 'image' | 'video' | 'annotation' | 'media' = editing
    ? editing.kind
    : draft.newKind;

  const startCreate = (kind: 'media' | 'annotation'): void => {
    setDraft({ ...initialDraft(currentMs), newKind: kind, mediaId: kind === 'media' ? (assets[0]?.id ?? '') : '' });
    setFormOpen(true);
  };

  const startEdit = (overlay: OverlayRecord): void => {
    const isAnnotation = overlay.kind === 'annotation';
    setDraft({
      editingId: overlay.id,
      newKind: isAnnotation ? 'annotation' : 'media',
      mediaId: overlay.mediaId ?? '',
      label: overlay.label ?? '',
      anchorKind: overlay.anchorKind,
      startSec: overlay.sourceStartMs / 1000,
      endSec: overlay.sourceEndMs / 1000,
      wordStartIdx: overlay.wordStartIdx ?? 0,
      wordEndIdx: overlay.wordEndIdx ?? (overlay.wordStartIdx ?? 0),
      mediaConfig: isAnnotation
        ? { ...DEFAULT_MEDIA_OVERLAY_CONFIG }
        : { ...(overlay.config as MediaOverlayConfig) },
      annotationConfig: isAnnotation
        ? { ...(overlay.config as AnnotationConfig), geometry: { ...(overlay.config as AnnotationConfig).geometry } }
        : { ...DEFAULT_ANNOTATION_CONFIG, geometry: { ...DEFAULT_ANNOTATION_CONFIG.geometry } },
    });
    setFormOpen(true);
  };

  const anchorPayload = (): OverlayAnchorInput | null => {
    if (draft.anchorKind === 'words') {
      if (!words.length) return null;
      return {
        anchorKind: 'words',
        wordStartIdx: draft.wordStartIdx,
        wordEndIdx: draft.wordEndIdx,
      };
    }
    // En edición se conserva el rango original si no se ha tocado.
    if (
      editing &&
      editing.anchorKind === 'time' &&
      Math.round(draft.startSec * 1000) === editing.sourceStartMs &&
      Math.round(draft.endSec * 1000) === editing.sourceEndMs
    ) {
      return {
        anchorKind: 'time',
        sourceStartMs: editing.sourceStartMs,
        sourceEndMs: editing.sourceEndMs,
      };
    }
    return {
      anchorKind: 'time',
      sourceStartMs: Math.round(draft.startSec * 1000),
      sourceEndMs: Math.round(draft.endSec * 1000),
    };
  };

  const create = useMutation({
    mutationFn: () => {
      const anchor = anchorPayload();
      if (!anchor) throw new Error('Indica un ancla válida (tiempo o palabras).');
      if (formKind === 'annotation') {
        return createOverlay(projectId, {
          kind: 'annotation',
          label: draft.label.trim() || null,
          anchor,
          config: draft.annotationConfig,
        });
      }
      if (!selectedAsset) throw new Error('Elige un medio de la biblioteca.');
      return createOverlay(projectId, {
        kind: selectedAsset.kind,
        mediaId: selectedAsset.id,
        label: draft.label.trim() || null,
        anchor,
        config: draft.mediaConfig,
      });
    },
    onSuccess: (next) => {
      onProjectUpdated(next);
      setFormOpen(false);
      onMessage('Overlay añadido.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const update = useMutation({
    mutationFn: () => {
      if (!draft.editingId) throw new Error('No hay overlay en edición.');
      const anchor = anchorPayload();
      if (!anchor) throw new Error('Indica un ancla válida (tiempo o palabras).');
      const patch: UpdateOverlayBody = {
        label: draft.label.trim() || null,
        anchor,
        config: formKind === 'annotation' ? draft.annotationConfig : draft.mediaConfig,
      };
      if (formKind !== 'annotation' && selectedAsset) patch.mediaId = selectedAsset.id;
      return updateOverlay(projectId, draft.editingId, patch);
    },
    onSuccess: (next) => {
      onProjectUpdated(next);
      setFormOpen(false);
      onMessage('Overlay actualizado.');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const remove = useMutation({
    mutationFn: (overlayId: string) => deleteOverlay(projectId, overlayId),
    onSuccess: (next) => {
      onProjectUpdated(next);
      setFormOpen(false);
      onMessage('Overlay borrado (la versión anterior queda en el historial).');
    },
    onError: (error: Error) => onMessage(error.message),
  });

  const saving = create.isPending || update.isPending;
  const mediaRect =
    draft.mediaConfig.layout === 'free'
      ? draft.mediaConfig.rect ?? { x: 0.1, y: 0.1, width: 0.8, height: 0.6 }
      : null;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Layers className="h-4 w-4" />
          <StepBadge
            step={step}
            label={`Overlays y anotaciones (${detail.overlays.length})`}
            optional={optional}
          />
        </CardTitle>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="outline" onClick={() => startCreate('media')}>
            <Plus className="h-3.5 w-3.5" /> Overlay
          </Button>
          <Button size="sm" variant="outline" onClick={() => startCreate('annotation')}>
            <Plus className="h-3.5 w-3.5" /> Anotación
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {!detail.overlays.length ? (
          <p className="text-muted-foreground">
            Sin overlays. Añade una imagen o clip de la biblioteca de{' '}
            <a href="#/media" className="underline hover:text-foreground">
              Medios
            </a>
            , o dibuja una anotación vectorial.
          </p>
        ) : (
          <ul className="divide-y divide-border/60">
            {detail.overlays.map((overlay) => {
              const outputWindow = overlay.outputWindow;
              const label =
                overlay.label ||
                (overlay.kind === 'annotation'
                  ? SHAPE_LABELS[(overlay.config as AnnotationConfig).shape]
                  : overlay.media?.originalName ?? 'Overlay');
              return (
                <li key={overlay.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="w-16 rounded bg-accent px-1.5 py-0.5 text-center capitalize text-muted-foreground">
                    {overlay.kind === 'annotation' ? 'anotación' : overlay.kind}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium" title={label}>
                    {label}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {overlay.anchorKind === 'words'
                      ? `palabras ${overlay.wordStartIdx}–${overlay.wordEndIdx}`
                      : 'tiempo'}{' '}
                    · {formatTime(overlay.sourceStartMs)} → {formatTime(overlay.sourceEndMs)}
                    {outputWindow
                      ? ` · salida ${formatTime(outputWindow.startMs)} → ${formatTime(outputWindow.endMs)}`
                      : ''}
                  </span>
                  {overlay.orphaned ? (
                    <span className="w-full text-warn sm:w-auto">
                      Huérfano: {REASON_LABELS[overlay.orphanReason ?? ''] ?? overlay.orphanReason}
                    </span>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => startEdit(overlay)}>
                    Editar
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Borrar overlay"
                    className="h-7 w-7 text-muted-foreground hover:text-fail"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm(`¿Borrar el overlay «${label}»?`)) {
                        remove.mutate(overlay.id);
                      }
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        {formOpen ? (
          <div className="space-y-3 rounded-md border border-border bg-background/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {editing ? 'Editar overlay' : formKind === 'annotation' ? 'Nueva anotación' : 'Nuevo overlay'}
              </span>
              <Button size="sm" variant="ghost" onClick={() => setFormOpen(false)}>
                Cancelar
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-muted-foreground">
                Etiqueta
                <input
                  value={draft.label}
                  onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                  placeholder="Opcional"
                  className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                />
              </label>
              {formKind !== 'annotation' ? (
                <label className="flex flex-col gap-1 text-muted-foreground">
                  Medio ({assets.length} en biblioteca)
                  <select
                    value={draft.mediaId}
                    onChange={(event) => setDraft({ ...draft, mediaId: event.target.value })}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                  >
                    <option value="">— Elige un medio —</option>
                    {assets.map((asset: MediaAsset) => (
                      <option key={asset.id} value={asset.id}>
                        [{asset.kind}] {asset.originalName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    checked={draft.anchorKind === 'time'}
                    onChange={() => setDraft({ ...draft, anchorKind: 'time' })}
                  />
                  Anclar por tiempo de origen
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    checked={draft.anchorKind === 'words'}
                    disabled={!words.length}
                    onChange={() => setDraft({ ...draft, anchorKind: 'words' })}
                  />
                  Anclar a palabras {words.length ? '' : '(sin transcripción)'}
                </label>
              </div>
              {draft.anchorKind === 'time' ? (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Entra (s del original)
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={draft.startSec}
                      onChange={(event) =>
                        setDraft({ ...draft, startSec: Number(event.target.value) })
                      }
                      className="w-28 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Sale (s del original)
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={draft.endSec}
                      onChange={(event) =>
                        setDraft({ ...draft, endSec: Number(event.target.value) })
                      }
                      className="w-28 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        startSec: Math.round(currentMs / 100) / 10,
                        endSec: Math.round((currentMs + 3000) / 100) / 10,
                      })
                    }
                  >
                    Usar posición actual
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Palabra inicial
                    <select
                      value={draft.wordStartIdx}
                      onChange={(event) =>
                        setDraft({ ...draft, wordStartIdx: Number(event.target.value) })
                      }
                      className="max-w-52 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    >
                      {words.map((word) => (
                        <option key={word.idx} value={word.idx}>
                          {word.idx} · {formatTime(word.startMs)} {word.word}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Palabra final
                    <select
                      value={draft.wordEndIdx}
                      onChange={(event) =>
                        setDraft({ ...draft, wordEndIdx: Number(event.target.value) })
                      }
                      className="max-w-52 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    >
                      {words.map((word) => (
                        <option key={word.idx} value={word.idx}>
                          {word.idx} · {formatTime(word.endMs)} {word.word}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </div>

            {formKind !== 'annotation' ? (
              <div className="space-y-2 border-t border-border/60 pt-2">
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Layout
                    <select
                      value={draft.mediaConfig.layout}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          mediaConfig: {
                            ...draft.mediaConfig,
                            layout: event.target.value as MediaOverlayConfig['layout'],
                          },
                        })
                      }
                      className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    >
                      {OVERLAY_LAYOUTS.map((layout) => (
                        <option key={layout} value={layout}>
                          {LAYOUT_LABELS[layout]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {draft.mediaConfig.layout === 'pip' ? (
                    <label className="flex flex-col gap-1 text-muted-foreground">
                      Esquina
                      <select
                        value={draft.mediaConfig.corner ?? 'tr'}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            mediaConfig: {
                              ...draft.mediaConfig,
                              corner: event.target.value as MediaOverlayConfig['corner'],
                            },
                          })
                        }
                        className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                      >
                        {OVERLAY_CORNERS.map((corner) => (
                          <option key={corner} value={corner}>
                            {corner}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Animación
                    <select
                      value={draft.mediaConfig.animation}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          mediaConfig: {
                            ...draft.mediaConfig,
                            animation: event.target.value as MediaOverlayConfig['animation'],
                          },
                        })
                      }
                      className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    >
                      {OVERLAY_ANIMATIONS.map((animation) => (
                        <option key={animation} value={animation}>
                          {animation}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {mediaRect ? (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(['x', 'y', 'width', 'height'] as const).map((key) => (
                      <label key={key} className="flex flex-col gap-1 text-muted-foreground">
                        {key} (0–1)
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max="1"
                          value={mediaRect[key]}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              mediaConfig: {
                                ...draft.mediaConfig,
                                rect: { ...mediaRect, [key]: Number(event.target.value) },
                              },
                            })
                          }
                          className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                    ))}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-end gap-4">
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Opacidad ({draft.mediaConfig.opacity.toFixed(2)})
                    <input
                      type="range"
                      min="0.1"
                      max="1"
                      step="0.05"
                      value={draft.mediaConfig.opacity}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          mediaConfig: {
                            ...draft.mediaConfig,
                            opacity: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Animación (ms)
                    <input
                      type="number"
                      min="0"
                      max="2000"
                      step="50"
                      value={draft.mediaConfig.animationMs}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          mediaConfig: {
                            ...draft.mediaConfig,
                            animationMs: Number(event.target.value),
                          },
                        })
                      }
                      className="w-24 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    z-index
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={draft.mediaConfig.zIndex}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          mediaConfig: {
                            ...draft.mediaConfig,
                            zIndex: Number(event.target.value),
                          },
                        })
                      }
                      className="w-20 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={draft.mediaConfig.loop}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          mediaConfig: { ...draft.mediaConfig, loop: event.target.checked },
                        })
                      }
                    />
                    Repetir clip
                  </label>
                </div>
              </div>
            ) : (
              <div className="space-y-2 border-t border-border/60 pt-2">
                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Forma
                    <select
                      value={draft.annotationConfig.shape}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            shape: event.target.value as AnnotationConfig['shape'],
                          },
                        })
                      }
                      className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    >
                      {ANNOTATION_SHAPES.map((shape) => (
                        <option key={shape} value={shape}>
                          {SHAPE_LABELS[shape]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Color
                    <input
                      type="color"
                      value={draft.annotationConfig.color}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            color: event.target.value,
                          },
                        })
                      }
                      className="h-7 w-full rounded border border-input bg-transparent"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Grosor ({draft.annotationConfig.strokeWidth})
                    <input
                      type="range"
                      min="2"
                      max="30"
                      step="1"
                      value={draft.annotationConfig.strokeWidth}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            strokeWidth: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Relleno ({Math.round(draft.annotationConfig.fillOpacity * 100)}%)
                    <input
                      type="range"
                      min="0"
                      max="0.8"
                      step="0.05"
                      value={draft.annotationConfig.fillOpacity}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            fillOpacity: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(['x1', 'y1', 'x2', 'y2'] as const).map((key) => (
                    <label key={key} className="flex flex-col gap-1 text-muted-foreground">
                      {key} (0–1)
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        max="1"
                        value={draft.annotationConfig.geometry[key]}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            annotationConfig: {
                              ...draft.annotationConfig,
                              geometry: {
                                ...draft.annotationConfig.geometry,
                                [key]: Number(event.target.value),
                              },
                            },
                          })
                        }
                        className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-end gap-4">
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Animación
                    <select
                      value={draft.annotationConfig.animation}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            animation: event.target.value as AnnotationConfig['animation'],
                          },
                        })
                      }
                      className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    >
                      {OVERLAY_ANIMATIONS.map((animation) => (
                        <option key={animation} value={animation}>
                          {animation}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    Animación (ms)
                    <input
                      type="number"
                      min="0"
                      max="2000"
                      step="50"
                      value={draft.annotationConfig.animationMs}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            animationMs: Number(event.target.value),
                          },
                        })
                      }
                      className="w-24 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-muted-foreground">
                    z-index
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={draft.annotationConfig.zIndex}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          annotationConfig: {
                            ...draft.annotationConfig,
                            zIndex: Number(event.target.value),
                          },
                        })
                      }
                      className="w-20 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                    />
                  </label>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                disabled={saving || (formKind !== 'annotation' && !selectedAsset)}
                onClick={() => (editing ? update.mutate() : create.mutate())}
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {editing ? 'Guardar cambios' : 'Añadir overlay'}
              </Button>
              {formKind !== 'annotation' && !assets.length ? (
                <span className="text-warn">
                  No hay medios: sube uno en <a href="#/media" className="underline">Medios</a>.
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
