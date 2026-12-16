import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Camera,
  Circle,
  FileText,
  Loader2,
  Plus,
  Save,
  Square,
  Trash2,
  Video,
} from 'lucide-react';
import type { FinishRecordingResponse, Job, RecordingMarkerInput } from '@videostudio/shared';
import { Teleprompter } from '@/components/teleprompter';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  cancelRecording,
  createRecordingSession,
  createScript,
  deleteScript,
  finishRecording,
  formatDuration,
  getJob,
  getScripts,
  updateScript,
} from '@/lib/api';
import {
  RecordingController,
  pickRecordingMimeType,
  type RecordingUploadState,
} from '@/lib/recorder';

type Phase =
  | 'idle'
  | 'countdown'
  | 'starting'
  | 'recording'
  | 'stopping'
  | 'upload-error'
  | 'finishing'
  | 'done'
  | 'error';

const describeMediaError = (error: unknown): string => {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Permiso de cámara o micrófono denegado. Revisa el candado de la barra de direcciones del navegador.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No se encontró cámara o micrófono en este equipo.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'La cámara o el micrófono están en uso por otra aplicación.';
  }
  if (name === 'OverconstrainedError') {
    return 'El dispositivo no admite la configuración solicitada. Prueba con otro dispositivo.';
  }
  return error instanceof Error ? error.message : String(error);
};

const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const KIND_LABELS: Record<RecordingMarkerInput['kind'], string> = {
  retake: 'Toma falsa',
  note: 'Nota',
  highlight: 'Momento bueno',
};

export default function Record() {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDeviceId, setVideoDeviceId] = useState('');
  const [audioDeviceId, setAudioDeviceId] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [mirror, setMirror] = useState(false);
  const [meter, setMeter] = useState(0);

  const [phase, setPhase] = useState<Phase>('idle');
  const [countdown, setCountdown] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [markers, setMarkers] = useState<RecordingMarkerInput[]>([]);
  const [openRetakeStart, setOpenRetakeStart] = useState<number | null>(null);
  const [uploadState, setUploadState] = useState<RecordingUploadState | null>(null);
  const [result, setResult] = useState<FinishRecordingResponse | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);

  const [teleprompterOpen, setTeleprompterOpen] = useState(false);
  const [scriptId, setScriptId] = useState<string | null>(null);
  const [scriptTitle, setScriptTitle] = useState('');
  const [scriptBody, setScriptBody] = useState('');

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cameraVideoRef = useRef<HTMLVideoElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const previewRafRef = useRef<number | null>(null);
  const mirrorRef = useRef(false);
  const lastMeterUpdateRef = useRef(0);
  const mountedRef = useRef(true);

  const controllerRef = useRef<RecordingController | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const startWallRef = useRef(0);
  const elapsedRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const countdownTimersRef = useRef<number[]>([]);
  const openRetakeRef = useRef<number | null>(null);
  const pendingMarkersRef = useRef<RecordingMarkerInput[]>([]);

  useEffect(() => {
    mirrorRef.current = mirror;
  }, [mirror]);

  const scripts = useQuery({ queryKey: ['scripts'], queryFn: getScripts, retry: 1 });

  const jobQuery = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => getJob(jobId ?? ''),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = (query.state.data as Job | undefined)?.status;
      return status && ['done', 'error', 'cancelled', 'interrupted'].includes(status) ? false : 1000;
    },
    retry: 0,
  });

  const saveScript = useMutation({
    mutationFn: () => {
      const title = scriptTitle.trim();
      const body = scriptBody.trim();
      if (scriptId) return updateScript(scriptId, { title, body });
      return createScript({ title, body });
    },
    onSuccess: (script) => {
      setScriptId(script.id);
      setScriptTitle(script.title);
      setScriptBody(script.body);
      void queryClient.invalidateQueries({ queryKey: ['scripts'] });
      setMessage(`Guion «${script.title}» guardado.`);
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const removeScript = useMutation({
    mutationFn: (id: string) => deleteScript(id),
    onSuccess: () => {
      setScriptId(null);
      void queryClient.invalidateQueries({ queryKey: ['scripts'] });
      setMessage('Guion borrado.');
    },
    onError: (error: Error) => setMessage(error.message),
  });

  const stopPreviewLoop = useCallback(() => {
    if (previewRafRef.current !== null) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    stopPreviewLoop();
    const stream = cameraStreamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
    cameraStreamRef.current = null;
    if (cameraVideoRef.current) cameraVideoRef.current.srcObject = null;
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;
    analyserRef.current = null;
    if (context) void context.close().catch(() => undefined);
    setCameraActive(false);
    setMeter(0);
  }, [stopPreviewLoop]);

  const startPreviewLoop = useCallback(() => {
    stopPreviewLoop();
    const loop = (): void => {
      const video = cameraVideoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.videoWidth > 0) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
          const dw = video.videoWidth * scale;
          const dh = video.videoHeight * scale;
          const dx = (canvas.width - dw) / 2;
          const dy = (canvas.height - dh) / 2;
          ctx.save();
          if (mirrorRef.current) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
          }
          ctx.drawImage(video, dx, dy, dw, dh);
          ctx.restore();
        }
      }
      const analyser = analyserRef.current;
      if (analyser) {
        const data = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const value of data) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
        const rms = Math.sqrt(sum / data.length);
        const now = performance.now();
        if (now - lastMeterUpdateRef.current > 80) {
          lastMeterUpdateRef.current = now;
          setMeter(Math.min(100, Math.round(rms * 180)));
        }
      }
      previewRafRef.current = requestAnimationFrame(loop);
    };
    previewRafRef.current = requestAnimationFrame(loop);
  }, [stopPreviewLoop]);

  const startCamera = useCallback(
    async (nextVideoId?: string, nextAudioId?: string): Promise<void> => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Este navegador no expone getUserMedia en este contexto. Abre la app en localhost/127.0.0.1 o HTTPS.',
        );
        return;
      }
      const videoId = nextVideoId ?? videoDeviceId;
      const audioId = nextAudioId ?? audioDeviceId;
      setCameraError(null);
      stopCamera();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(videoId ? { deviceId: { exact: videoId } } : {}),
            width: { ideal: 1080 },
            height: { ideal: 1920 },
            frameRate: { ideal: 30 },
          },
          audio: {
            ...(audioId ? { deviceId: { exact: audioId } } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (!mountedRef.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        cameraStreamRef.current = stream;
        const video = cameraVideoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => undefined);
        }
        setCameraActive(true);
        const enumerated = await navigator.mediaDevices.enumerateDevices();
        setDevices(enumerated);
        const audioTrack = stream.getAudioTracks()[0];
        if (audioTrack) {
          const AudioCtor =
            window.AudioContext ??
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AudioCtor) {
            const context = new AudioCtor();
            const source = context.createMediaStreamSource(stream);
            const analyser = context.createAnalyser();
            analyser.fftSize = 512;
            source.connect(analyser);
            audioContextRef.current = context;
            analyserRef.current = analyser;
          }
        }
        startPreviewLoop();
      } catch (error) {
        if (mountedRef.current) {
          setCameraError(describeMediaError(error));
          stopCamera();
        }
      }
    },
    [audioDeviceId, videoDeviceId, startPreviewLoop, stopCamera],
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearCountdown = useCallback(() => {
    for (const timer of countdownTimersRef.current) window.clearTimeout(timer);
    countdownTimersRef.current = [];
    setCountdown(null);
  }, []);

  const finalizeRecording = useCallback(
    async (finalMarkers: RecordingMarkerInput[], sessionId: string): Promise<void> => {
      setPhase('finishing');
      try {
        const response = await finishRecording(sessionId, {
          markers: finalMarkers,
          createProject: true,
        });
        setResult(response);
        setJobId(response.jobId);
        setPhase('done');
        setMessage(
          response.project
            ? 'Grabación guardada y proyecto creado. Preparando proxy en segundo plano…'
            : 'Grabación guardada.',
        );
        stopCamera();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error));
        setPhase('error');
      }
    },
    [stopCamera],
  );

  const beginRecording = useCallback(async (): Promise<void> => {
    const mimeType = pickRecordingMimeType();
    if (!mimeType) {
      setMessage(
        'Este navegador no soporta MediaRecorder con WebM (VP8/VP9 + Opus). Prueba con Chrome/Chromium actualizado.',
      );
      setPhase('error');
      return;
    }
    if (!cameraStreamRef.current || !canvasRef.current) {
      setMessage('Activa la cámara antes de grabar.');
      setPhase('idle');
      return;
    }
    setPhase('starting');
    let sessionId: string;
    try {
      const session = await createRecordingSession();
      sessionId = session.id;
    } catch (error) {
      setMessage(`No se pudo iniciar la grabación en el servidor: ${error instanceof Error ? error.message : String(error)}`);
      setPhase('error');
      return;
    }
    sessionIdRef.current = sessionId;
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    const canvas = canvasRef.current;
    if (!canvas) {
      setPhase('idle');
      return;
    }
    const audioTrack = cameraStreamRef.current?.getAudioTracks()[0] ?? null;
    const controller = new RecordingController({
      sessionId,
      canvas,
      audioTrack,
      mimeType,
      chunkMs: 2000,
      onState: (state) => setUploadState(state),
      onFatalError: (text) => setMessage(text),
    });
    controllerRef.current = controller;
    setMarkers([]);
    pendingMarkersRef.current = [];
    openRetakeRef.current = null;
    setOpenRetakeStart(null);
    setUploadState(null);
    setResult(null);
    setJobId(null);
    startWallRef.current = performance.now();
    elapsedRef.current = 0;
    setElapsedMs(0);
    controller.start();
    setPhase('recording');
    timerRef.current = window.setInterval(() => {
      const value = Math.round(performance.now() - startWallRef.current);
      elapsedRef.current = value;
      setElapsedMs(value);
    }, 100);
  }, []);

  const startCountdown = useCallback(() => {
    if (!cameraActive) {
      setMessage('Activa la cámara antes de grabar.');
      return;
    }
    clearCountdown();
    clearTimer();
    setMessage(null);
    setPhase('countdown');
    setCountdown(3);
    countdownTimersRef.current = [
      window.setTimeout(() => setCountdown(2), 1000),
      window.setTimeout(() => setCountdown(1), 2000),
      window.setTimeout(() => {
        setCountdown(null);
        countdownTimersRef.current = [];
        void beginRecording();
      }, 3000),
    ];
  }, [cameraActive, beginRecording, clearCountdown, clearTimer]);

  const cancelCountdown = useCallback(() => {
    clearCountdown();
    if (phase === 'countdown') setPhase('idle');
  }, [clearCountdown, phase]);

  const toggleRetake = useCallback(() => {
    if (phase !== 'recording') return;
    const now = Math.max(0, Math.round(performance.now() - startWallRef.current));
    elapsedRef.current = now;
    if (openRetakeRef.current === null) {
      openRetakeRef.current = now;
      setOpenRetakeStart(now);
      return;
    }
    const start = openRetakeRef.current;
    openRetakeRef.current = null;
    setOpenRetakeStart(null);
    if (now > start) {
      setMarkers((previous) => [...previous, { kind: 'retake', timeMs: start, endMs: now, note: null }]);
    }
  }, [phase]);

  const addNoteMarker = useCallback(() => {
    if (phase !== 'recording') return;
    const now = Math.max(0, Math.round(performance.now() - startWallRef.current));
    elapsedRef.current = now;
    setMarkers((previous) => [...previous, { kind: 'note', timeMs: now, endMs: null, note: null }]);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (event.repeat) return;
      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        toggleRetake();
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        addNoteMarker();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, toggleRetake, addNoteMarker]);

  const stopRecording = useCallback(async (): Promise<void> => {
    const controller = controllerRef.current;
    const sessionId = sessionIdRef.current;
    if (phase !== 'recording' || !controller || !sessionId) return;
    clearTimer();
    const finalElapsed = Math.max(0, Math.round(performance.now() - startWallRef.current));
    elapsedRef.current = finalElapsed;
    setElapsedMs(finalElapsed);

    let finalMarkers = markers;
    const retakeStart = openRetakeRef.current;
    if (retakeStart !== null) {
      openRetakeRef.current = null;
      setOpenRetakeStart(null);
      if (finalElapsed > retakeStart) {
        finalMarkers = [
          ...markers,
          { kind: 'retake', timeMs: retakeStart, endMs: finalElapsed, note: null },
        ];
        setMarkers(finalMarkers);
      }
    }
    pendingMarkersRef.current = finalMarkers;
    setPhase('stopping');
    try {
      await controller.stop();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setPhase('upload-error');
      return;
    }
    controllerRef.current = null;
    sessionIdRef.current = null;
    await finalizeRecording(finalMarkers, sessionId);
  }, [phase, markers, clearTimer, finalizeRecording]);

  const retryUpload = useCallback(async (): Promise<void> => {
    const controller = controllerRef.current;
    const sessionId = sessionIdRef.current;
    if (!controller || !sessionId) return;
    try {
      await controller.retry();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      return;
    }
    setMessage(null);
    if (phase === 'upload-error') {
      controllerRef.current = null;
      sessionIdRef.current = null;
      setUploadState(null);
      await finalizeRecording(pendingMarkersRef.current, sessionId);
    }
  }, [phase, finalizeRecording]);

  const discardRecording = useCallback((): void => {
    clearTimer();
    clearCountdown();
    const controller = controllerRef.current;
    controllerRef.current = null;
    if (controller) controller.abort();
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sessionId) void cancelRecording(sessionId).catch(() => undefined);
    pendingMarkersRef.current = [];
    openRetakeRef.current = null;
    setOpenRetakeStart(null);
    setMarkers([]);
    setElapsedMs(0);
    setUploadState(null);
    setResult(null);
    setJobId(null);
    setMessage('Grabación descartada.');
    setPhase('idle');
  }, [clearCountdown, clearTimer]);

  useEffect(() => {
    mountedRef.current = true;
    void navigator.mediaDevices
      ?.enumerateDevices?.()
      .then((list) => {
        if (mountedRef.current) setDevices(list);
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
      clearTimer();
      clearCountdown();
      const controller = controllerRef.current;
      if (controller) controller.abort();
      const sessionId = sessionIdRef.current;
      if (sessionId) void cancelRecording(sessionId).catch(() => undefined);
      stopCamera();
    };
  }, [clearCountdown, clearTimer, stopCamera]);

  const secureContext = window.isSecureContext;
  const mediaSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const cameras = devices.filter((device) => device.kind === 'videoinput');
  const microphones = devices.filter((device) => device.kind === 'audioinput');
  const busyRecording = ['countdown', 'starting', 'recording', 'stopping', 'finishing'].includes(phase);
  const recordingNow = phase === 'recording';
  const uploadError = uploadState?.error ?? null;

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Grabar</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Grabación y teleprompter</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Todo ocurre en local: la cámara se normaliza a 1080×1920 en el navegador y los trozos se
          suben a esta instancia. Nada sale de la máquina.
        </p>
      </header>

      {message ? (
        <p
          className={`rounded-md border px-3 py-2 text-xs ${
            phase === 'error' || phase === 'upload-error'
              ? 'border-fail/40 bg-fail/10 text-fail'
              : 'border-border bg-card text-muted-foreground'
          }`}
        >
          {message}
        </p>
      ) : null}

      {(!secureContext || !mediaSupported) ? (
        <Card className="border-warn/50">
          <CardHeader className="flex-row items-center gap-2 space-y-0">
            <AlertTriangle className="h-4 w-4 text-warn" />
            <CardTitle className="text-sm">Cámara no disponible en este contexto</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {!secureContext
              ? 'getUserMedia solo funciona en localhost, 127.0.0.1 o HTTPS. Abre la app desde http://127.0.0.1:3000.'
              : 'Este navegador no soporta getUserMedia o MediaRecorder. Usa Chrome/Chromium actualizado.'}
          </CardContent>
        </Card>
      ) : null}

      {phase === 'done' && result ? (
        <Card className="border-ok/40">
          <CardHeader>
            <CardTitle className="text-sm">Grabación guardada</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <p>
              <strong>{result.video.originalName}</strong> · {formatDuration(result.video.durationMs)} ·{' '}
              {result.video.width}×{result.video.height} · {result.video.videoCodec ?? '—'}
            </p>
            <p className="text-muted-foreground">
              {result.markers.length} marcador{result.markers.length === 1 ? '' : 'es'} guardado
              {result.markers.length === 1 ? '' : 's'}.
            </p>
            {jobQuery.data ? (
              <p className="text-muted-foreground">
                Preparando proxy: {jobQuery.data.status} · {Math.round(jobQuery.data.progress)} %
                {jobQuery.data.error ? ` · ${jobQuery.data.error}` : ''}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {result.project ? (
                <a
                  href={`#/projects/${result.project.id}`}
                  className="rounded-md border border-border px-3 py-1.5 font-medium hover:bg-accent"
                >
                  Abrir proyecto
                </a>
              ) : null}
              <a
                href="#/videos"
                className="rounded-md border border-border px-3 py-1.5 hover:bg-accent"
              >
                Ir a la biblioteca
              </a>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setResult(null);
                  setJobId(null);
                  setMarkers([]);
                  setPhase('idle');
                  setMessage(null);
                }}
              >
                Nueva grabación
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[420px_1fr]">
        <Card className="h-fit">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Camera className="h-4 w-4" /> Cámara
            </CardTitle>
            {recordingNow ? (
              <span className="flex items-center gap-1.5 rounded-full bg-fail/15 px-2 py-0.5 text-xs font-semibold text-fail">
                <Circle className="h-2.5 w-2.5 fill-current" /> REC {formatElapsed(elapsedMs)}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">{formatElapsed(elapsedMs)}</span>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="relative overflow-hidden rounded-md border border-border bg-black">
              <canvas
                ref={canvasRef}
                width={1080}
                height={1920}
                className="aspect-[9/16] w-full"
              />
              <video ref={cameraVideoRef} className="hidden" muted playsInline />
              {!cameraActive ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
                  <Video className="h-6 w-6" />
                  Activa la cámara para ver la vista previa 1080×1920.
                </div>
              ) : null}
              {countdown !== null ? (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-8xl font-bold text-white">
                  {countdown}
                </div>
              ) : null}
            </div>

            {cameraError ? <p className="text-xs text-fail">{cameraError}</p> : null}

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Nivel de micrófono</span>
                <span>{meter} %</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full transition-all ${meter > 85 ? 'bg-fail' : meter > 55 ? 'bg-warn' : 'bg-ok'}`}
                  style={{ width: `${meter}%` }}
                />
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                Cámara
                <select
                  value={videoDeviceId}
                  disabled={busyRecording}
                  onChange={(event) => {
                    const value = event.target.value;
                    setVideoDeviceId(value);
                    if (cameraActive) void startCamera(value, audioDeviceId);
                  }}
                  className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                >
                  <option value="">Predeterminada</option>
                  {cameras.map((device, index) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Cámara ${index + 1}`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                Micrófono
                <select
                  value={audioDeviceId}
                  disabled={busyRecording}
                  onChange={(event) => {
                    const value = event.target.value;
                    setAudioDeviceId(value);
                    if (cameraActive) void startCamera(videoDeviceId, value);
                  }}
                  className="rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                >
                  <option value="">Predeterminado</option>
                  {microphones.map((device, index) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Micrófono ${index + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busyRecording}
                onClick={() => (cameraActive ? stopCamera() : void startCamera())}
              >
                {cameraActive ? 'Parar cámara' : 'Activar cámara'}
              </Button>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={mirror}
                  disabled={busyRecording}
                  onChange={(event) => setMirror(event.target.checked)}
                />
                Espejo (se graba igual que se ve)
              </label>
            </div>

            <div className="space-y-2 border-t border-border/60 pt-3">
              {phase === 'idle' || phase === 'error' ? (
                <Button
                  className="w-full"
                  disabled={!cameraActive || !mediaSupported}
                  onClick={startCountdown}
                >
                  <Circle className="h-4 w-4 fill-current" /> Grabar (cuenta atrás 3 s)
                </Button>
              ) : null}
              {phase === 'countdown' ? (
                <div className="flex items-center gap-2">
                  <span className="flex-1 text-xs text-muted-foreground">Cuenta atrás…</span>
                  <Button size="sm" variant="outline" onClick={cancelCountdown}>
                    Cancelar
                  </Button>
                </div>
              ) : null}
              {phase === 'starting' || phase === 'stopping' || phase === 'finishing' ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {phase === 'starting'
                    ? 'Iniciando grabación…'
                    : phase === 'stopping'
                      ? 'Subiendo último tramo…'
                      : 'Guardando grabación…'}
                </p>
              ) : null}
              {recordingNow || phase === 'upload-error' ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!recordingNow}
                      onClick={toggleRetake}
                    >
                      M · {openRetakeStart !== null ? 'Cerrar toma falsa' : 'Toma falsa'}
                    </Button>
                    <Button size="sm" variant="outline" disabled={!recordingNow} onClick={addNoteMarker}>
                      <Plus className="h-3.5 w-3.5" /> N · Nota
                    </Button>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      className="flex-1"
                      variant="outline"
                      disabled={recordingNow ? Boolean(uploadError) : true}
                      onClick={() => void stopRecording()}
                    >
                      <Square className="h-3.5 w-3.5" /> Detener
                    </Button>
                    <Button variant="outline" className="text-fail" onClick={discardRecording}>
                      <Trash2 className="h-3.5 w-3.5" /> Descartar
                    </Button>
                  </div>
                </div>
              ) : null}

              {uploadState ? (
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  <p>
                    Chunks subidos: {uploadState.uploadedChunks} ·{' '}
                    {(uploadState.uploadedBytes / (1024 * 1024)).toFixed(1)} MB
                    {uploadState.pendingChunks > 0 ? ` · pendientes ${uploadState.pendingChunks}` : ''}
                  </p>
                  {uploadState.error ? (
                    <div className="flex flex-wrap items-center gap-2 text-fail">
                      <span>Error subiendo chunk: {uploadState.error}</span>
                      <Button size="sm" variant="outline" onClick={() => void retryUpload()}>
                        Reintentar
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-sm">
                <FileText className="h-4 w-4" /> Guion y teleprompter
              </CardTitle>
              <Button
                size="sm"
                disabled={!scriptBody.trim()}
                onClick={() => setTeleprompterOpen(true)}
              >
                Abrir teleprompter
              </Button>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={scriptId ?? ''}
                  onChange={(event) => {
                    const id = event.target.value;
                    const found = scripts.data?.find((item) => item.id === id);
                    setScriptId(found?.id ?? null);
                    setScriptTitle(found?.title ?? '');
                    setScriptBody(found?.body ?? '');
                  }}
                  className="min-w-52 rounded-md border border-input bg-transparent px-2 py-1 text-xs text-foreground"
                >
                  <option value="">— Guion nuevo —</option>
                  {(scripts.data ?? []).map((script) => (
                    <option key={script.id} value={script.id}>
                      {script.title}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setScriptId(null);
                    setScriptTitle('');
                    setScriptBody('');
                  }}
                >
                  Nuevo
                </Button>
                {scriptId ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-fail"
                    disabled={removeScript.isPending}
                    onClick={() => {
                      if (window.confirm('¿Borrar este guion guardado?')) removeScript.mutate(scriptId);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Borrar
                  </Button>
                ) : null}
              </div>
              {scripts.error ? (
                <p className="text-fail">
                  No se pudieron cargar los guiones guardados:{' '}
                  {scripts.error instanceof Error ? scripts.error.message : String(scripts.error)}
                </p>
              ) : null}
              <input
                value={scriptTitle}
                onChange={(event) => setScriptTitle(event.target.value)}
                placeholder="Título del guion"
                aria-label="Título del guion"
                className="w-full rounded-md border border-input bg-transparent px-2 py-1.5 text-sm text-foreground"
              />
              <textarea
                value={scriptBody}
                onChange={(event) => setScriptBody(event.target.value)}
                placeholder="Pega aquí tu monólogo…"
                rows={8}
                aria-label="Texto del guion"
                className="w-full resize-y rounded-md border border-input bg-transparent px-2 py-1.5 text-sm leading-relaxed text-foreground"
              />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    saveScript.isPending || !scriptTitle.trim() || !scriptBody.trim()
                  }
                  onClick={() => saveScript.mutate()}
                >
                  <Save className="h-3.5 w-3.5" /> Guardar guion
                </Button>
                <span className="text-muted-foreground">
                  {scriptBody.length} caracteres · se guarda en SQLite local
                </span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-sm">Marcadores en vivo ({markers.length})</CardTitle>
              <span className="text-xs text-muted-foreground">M · toma falsa · N · nota</span>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {openRetakeStart !== null ? (
                <p className="text-warn">
                  Toma falsa abierta en {formatElapsed(openRetakeStart)} · pulsa M para cerrarla.
                </p>
              ) : null}
              {!markers.length && openRetakeStart === null ? (
                <p className="text-muted-foreground">
                  Durante la grabación, pulsa M para marcar el inicio y el fin de una toma falsa, o
                  N para dejar una nota en el instante actual.
                </p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {markers.map((marker, index) => (
                    <li key={`${marker.timeMs}-${index}`} className="flex items-center gap-2 py-1.5">
                      <span className="w-20 rounded bg-accent px-1.5 py-0.5 text-center text-muted-foreground">
                        {KIND_LABELS[marker.kind ?? 'note']}
                      </span>
                      <span className="tabular-nums">
                        {formatElapsed(marker.timeMs)}
                        {marker.endMs ? ` → ${formatElapsed(marker.endMs)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Teleprompter
        open={teleprompterOpen}
        text={scriptBody}
        onClose={() => setTeleprompterOpen(false)}
      />
    </main>
  );
}
