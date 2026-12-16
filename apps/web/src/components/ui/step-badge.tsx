import * as React from 'react';

interface StepBadgeProps {
  /** Número de paso del flujo, p. ej. «Paso 2». */
  step?: string;
  /** Título visible de la tarjeta. */
  label: React.ReactNode;
  /** Marca la tarjeta como opcional dentro del flujo. */
  optional?: boolean;
}

/** Cabecera de tarjeta con paso y etiqueta «Opcional» para guiar el orden de edición. */
export function StepBadge({ step, label, optional = false }: StepBadgeProps) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {step ? (
        <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {step}
        </span>
      ) : null}
      <span>{label}</span>
      {optional ? (
        <span className="rounded-full border border-warn/50 bg-warn/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-warn">
          Opcional
        </span>
      ) : null}
    </span>
  );
}
