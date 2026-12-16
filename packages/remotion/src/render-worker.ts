import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExportProps } from '@videostudio/shared';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';

// stdout queda reservado para NDJSON de progreso.
console.log = (...args: unknown[]) => console.error(...args);

const emit = (event: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify(event)}\n`);
};

interface WorkerInput {
  props: ExportProps;
  outputLocation: string;
  concurrency?: number;
}

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString('utf8');
};

const main = async (): Promise<void> => {
  const input = JSON.parse(await readStdin()) as WorkerInput;
  const entryPoint = join(dirname(fileURLToPath(import.meta.url)), 'entry.js');

  emit({ type: 'progress', progress: 1, stage: 'bundle' });
  const serveUrl = await bundle({
    entryPoint,
    onProgress: (percent: number) => {
      emit({ type: 'progress', progress: Math.min(4, 1 + Math.round(percent * 0.03)) });
    },
  });

  const composition = await selectComposition({
    serveUrl,
    id: 'VerticalMonologue',
    inputProps: input.props,
  });

  emit({ type: 'progress', progress: 5, stage: 'render' });
  await renderMedia({
    composition,
    serveUrl,
    codec: 'prores',
    proResProfile: 'hq',
    outputLocation: input.outputLocation,
    inputProps: input.props,
    muted: true,
    concurrency: input.concurrency ?? 2,
    onProgress: ({ progress }: { progress: number }) => {
      emit({ type: 'progress', progress: Math.round(5 + progress * 95) });
    },
  });
  emit({ type: 'progress', progress: 100, stage: 'done' });
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});
