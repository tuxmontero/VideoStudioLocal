import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Logger } from 'pino';
import {
  DEFAULT_WATCH_SETTINGS,
  MEDIA_EXTENSIONS,
  WatchSettingsSchema,
  WatchStateSchema,
  type WatchImport,
  type WatchSettings,
  type WatchState,
} from '@videostudio/shared';
import type { Config } from '../config.js';
import type { JobsRepo } from '../db/jobs.js';
import type { SettingsRepo } from '../db/settings.js';
import type { WatchImportsRepo } from '../db/watch-imports.js';
import { HttpError } from '../http-error.js';
import type { JobRunner } from './jobs.js';
import type { ProjectService } from './projects.js';
import type { VideoService } from './videos.js';

const WATCH_KEY = 'watch_folder';

interface WatchServiceDeps {
  config: Config;
  videoService: VideoService;
  projects: ProjectService;
  jobsRepo: JobsRepo;
  jobs: JobRunner;
  imports: WatchImportsRepo;
  settings: SettingsRepo;
  logger: Logger;
  intervalMs?: number;
  stableMs?: number;
}

export interface WatchScanResult {
  scanned: number;
  ingested: number;
  duplicates: number;
  errors: number;
  skipped: number;
}

interface PendingFile {
  mtimeMs: number;
  sizeBytes: number;
  firstSeenAt: number;
}

/** Carpeta vigilada en DATA_DIR/watch: importa vídeos por copia/dedupe sin tocar el original. */
export class WatchService {
  private timer: NodeJS.Timeout | null = null;
  private readonly pending = new Map<string, PendingFile>();
  private readonly watchDir: string;
  private readonly intervalMs: number;
  private readonly stableMs: number;
  private scanning = false;

  constructor(private readonly deps: WatchServiceDeps) {
    this.watchDir = join(deps.config.DATA_DIR, 'watch');
    this.intervalMs = deps.intervalMs ?? 5000;
    this.stableMs = deps.stableMs ?? 2500;
  }

  private loadSettings(): WatchSettings {
    const raw = this.deps.settings.getJson(WATCH_KEY);
    const checked = WatchSettingsSchema.safeParse(raw);
    return checked.success ? checked.data : { ...DEFAULT_WATCH_SETTINGS };
  }

  getState(): WatchState {
    return WatchStateSchema.parse({
      settings: this.loadSettings(),
      watchDir: this.watchDir,
      imports: this.deps.imports.listRecent(50),
    });
  }

  listImports(limit = 100): WatchImport[] {
    return this.deps.imports.listRecent(Math.min(Math.max(limit, 1), 200));
  }

  updateSettings(input: unknown): WatchState {
    const settings = WatchSettingsSchema.parse(input);
    this.deps.settings.setJson(WATCH_KEY, settings);
    if (settings.enabled) this.start();
    else this.stop();
    this.deps.logger.info({ enabled: settings.enabled }, 'ajustes de carpeta vigilada');
    return this.getState();
  }

  start(): void {
    const settings = this.loadSettings();
    if (!settings.enabled) return;
    if (!existsSync(this.watchDir)) mkdirSync(this.watchDir, { recursive: true });
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.scanOnce().catch((error: unknown) => {
        this.deps.logger.warn({ error: String(error) }, 'error escaneando carpeta vigilada');
      });
    }, this.intervalMs);
    this.timer.unref();
    void this.scanOnce().catch((error: unknown) => {
      this.deps.logger.warn({ error: String(error) }, 'error escaneando carpeta vigilada');
    });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async scanOnce(options: { ignoreStability?: boolean; ignoreEnabled?: boolean } = {}): Promise<WatchScanResult> {
    const result: WatchScanResult = { scanned: 0, ingested: 0, duplicates: 0, errors: 0, skipped: 0 };
    const settings = this.loadSettings();
    if (!settings.enabled && !options.ignoreEnabled) return result;
    if (this.scanning) return result;
    this.scanning = true;
    try {
      if (!existsSync(this.watchDir)) return result;
      let entries;
      try {
        entries = readdirSync(this.watchDir, { withFileTypes: true });
      } catch {
        return result;
      }
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const ext = extname(entry.name).toLowerCase();
        if (!(MEDIA_EXTENSIONS.video as readonly string[]).includes(ext)) continue;
        result.scanned += 1;
        const fullPath = join(this.watchDir, entry.name);
        let fileStat;
        try {
          fileStat = statSync(fullPath);
        } catch {
          result.skipped += 1;
          continue;
        }
        if (fileStat.size <= 0) {
          result.skipped += 1;
          continue;
        }
        if (this.deps.imports.findByVersion(entry.name, Math.round(fileStat.mtimeMs), fileStat.size)) {
          result.skipped += 1;
          continue;
        }
        if (!options.ignoreStability) {
          const previous = this.pending.get(entry.name);
          if (
            !previous ||
            previous.mtimeMs !== Math.round(fileStat.mtimeMs) ||
            previous.sizeBytes !== fileStat.size
          ) {
            this.pending.set(entry.name, {
              mtimeMs: Math.round(fileStat.mtimeMs),
              sizeBytes: fileStat.size,
              firstSeenAt: Date.now(),
            });
            result.skipped += 1;
            continue;
          }
          if (Date.now() - previous.firstSeenAt < this.stableMs) {
            result.skipped += 1;
            continue;
          }
        }
        this.pending.delete(entry.name);
        await this.processFile(entry.name, fullPath, Math.round(fileStat.mtimeMs), fileStat.size, settings, result);
      }
      return result;
    } finally {
      this.scanning = false;
    }
  }

  private async processFile(
    name: string,
    fullPath: string,
    mtimeMs: number,
    sizeBytes: number,
    settings: WatchSettings,
    result: WatchScanResult,
  ): Promise<void> {
    const { videoService, projects, jobsRepo, jobs, imports, logger } = this.deps;
    try {
      const video = await videoService.ingest({
        originalName: name,
        stream: createReadStream(fullPath),
      });
      imports.insert({
        id: randomUUID(),
        path: name,
        mtimeMs,
        sizeBytes,
        videoId: video.id,
        status: 'ingested',
        error: null,
      });
      if (settings.prepare) {
        jobsRepo.insert({ id: randomUUID(), type: 'prepare_video', videoId: video.id });
        jobs.notifyNewJob();
      }
      if (settings.createProject) {
        try {
          projects.create({ videoId: video.id });
        } catch (error) {
          logger.warn({ videoId: video.id, error: String(error) }, 'no se pudo crear el proyecto');
        }
      }
      result.ingested += 1;
      logger.info({ name, videoId: video.id }, 'vídeo importado de la carpeta vigilada');
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 409) {
        const existingId =
          typeof error.details?.videoId === 'string' ? error.details.videoId : null;
        imports.insert({
          id: randomUUID(),
          path: name,
          mtimeMs,
          sizeBytes,
          videoId: existingId,
          status: 'duplicate',
          error: null,
        });
        result.duplicates += 1;
        logger.info({ name, videoId: existingId }, 'vídeo duplicado en la carpeta vigilada');
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      imports.insert({
        id: randomUUID(),
        path: name,
        mtimeMs,
        sizeBytes,
        videoId: null,
        status: 'error',
        error: message.slice(0, 300),
      });
      result.errors += 1;
      logger.warn({ name }, 'error importando vídeo de la carpeta vigilada');
    }
  }
}
