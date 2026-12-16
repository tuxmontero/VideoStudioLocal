import { cn } from '@/lib/utils';
import type { CheckStatus } from '@videostudio/shared';

const styles: Record<CheckStatus, string> = {
  ok: 'border-ok/40 bg-ok/10 text-ok',
  warn: 'border-warn/40 bg-warn/10 text-warn',
  fail: 'border-fail/40 bg-fail/10 text-fail',
  unknown: 'border-border bg-muted text-muted-foreground',
};

const labels: Record<CheckStatus, string> = {
  ok: 'OK',
  warn: 'Aviso',
  fail: 'Fallo',
  unknown: 'Desconocido',
};

export function StatusBadge({ status, className }: { status: CheckStatus; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
        styles[status],
        className,
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {labels[status]}
    </span>
  );
}