import { uploadRecordingChunk } from './api';

export interface RecordingUploadState {
  uploadedChunks: number;
  uploadedBytes: number;
  pendingChunks: number;
  error: string | null;
  uploading: boolean;
}

export interface RecordingControllerOptions {
  sessionId: string;
  canvas: HTMLCanvasElement;
  audioTrack: MediaStreamTrack | null;
  mimeType: string;
  chunkMs?: number;
  onState?: (state: RecordingUploadState) => void;
  onFatalError?: (message: string) => void;
}

const CANDIDATE_MIME_TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

/** Primer mimeType de MediaRecorder soportado por el navegador. */
export function pickRecordingMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const type of CANDIDATE_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      // Algunos navegadores lanzan con tipos desconocidos
    }
  }
  return null;
}

/**
 * Graba el canvas 1080×1920 + la pista de audio del micrófono con
 * MediaRecorder y sube los chunks secuencialmente. Si un chunk falla, queda
 * al frente de la cola para reintentar; nunca se salta un chunk.
 */
export class RecordingController {
  private readonly sessionId: string;
  private readonly canvas: HTMLCanvasElement;
  private readonly audioTrack: MediaStreamTrack | null;
  private readonly mimeType: string;
  private readonly chunkMs: number;
  private readonly onState?: (state: RecordingUploadState) => void;
  private readonly onFatalError?: (message: string) => void;
  private readonly stream: MediaStream;
  private readonly canvasTrack: MediaStreamTrack | null;
  private readonly recorder: MediaRecorder;
  private readonly queue: Blob[] = [];
  private processing = false;
  private uploadedChunks = 0;
  private uploadedBytes = 0;
  private error: string | null = null;
  private disposed = false;

  constructor(options: RecordingControllerOptions) {
    this.sessionId = options.sessionId;
    this.canvas = options.canvas;
    this.audioTrack = options.audioTrack;
    this.mimeType = options.mimeType;
    this.chunkMs = options.chunkMs ?? 2000;
    this.onState = options.onState;
    this.onFatalError = options.onFatalError;

    const canvasStream = this.canvas.captureStream(30);
    this.canvasTrack = canvasStream.getVideoTracks()[0] ?? null;
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    if (this.audioTrack) tracks.push(this.audioTrack);
    this.stream = new MediaStream(tracks);
    this.recorder = new MediaRecorder(this.stream, { mimeType: this.mimeType });
    this.recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) this.enqueue(event.data);
    };
    this.recorder.onerror = () => {
      this.onFatalError?.('El navegador detuvo la grabación por un error de MediaRecorder.');
    };
  }

  start(): void {
    this.recorder.start(this.chunkMs);
    this.emit();
  }

  private emit(): void {
    this.onState?.({
      uploadedChunks: this.uploadedChunks,
      uploadedBytes: this.uploadedBytes,
      pendingChunks: this.queue.length,
      error: this.error,
      uploading: this.processing || this.queue.length > 0,
    });
  }

  private enqueue(blob: Blob): void {
    if (this.disposed) return;
    this.queue.push(blob);
    this.emit();
    void this.processQueue();
  }

  private async processQueue(): Promise<void> {
    if (this.processing || this.disposed) return;
    this.processing = true;
    this.emit();
    while (this.queue.length && !this.disposed) {
      const blob = this.queue[0];
      if (!blob) break;
      try {
        const result = await uploadRecordingChunk(this.sessionId, blob);
        if (this.disposed) break;
        this.queue.shift();
        this.uploadedChunks += 1;
        this.uploadedBytes = result.totalBytes;
        this.error = null;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        break;
      }
      this.emit();
    }
    this.processing = false;
    this.emit();
  }

  /** Reintenta el chunk fallido y continúa la cola. */
  async retry(): Promise<void> {
    if (this.disposed) return;
    if (this.error) {
      this.error = null;
      this.emit();
    }
    await this.processQueue();
    if (this.error) throw new Error(this.error);
  }

  private async waitForUploads(): Promise<void> {
    while (this.processing || this.queue.length) {
      if (this.disposed) return;
      if (this.error) throw new Error(this.error);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (this.error) throw new Error(this.error);
  }

  /** Detiene el MediaRecorder, espera al último chunk y a que se suba todo. */
  async stop(): Promise<void> {
    if (this.recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        this.recorder.addEventListener('stop', () => resolve(), { once: true });
        this.recorder.stop();
      });
    }
    this.canvasTrack?.stop();
    await this.waitForUploads();
  }

  /** Corta sin esperar a los envíos (descartar). */
  abort(): void {
    this.disposed = true;
    try {
      if (this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      // ya inactivo
    }
    this.canvasTrack?.stop();
    this.queue.length = 0;
  }
}
