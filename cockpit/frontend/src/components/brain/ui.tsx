// Small building blocks shared by the brain views (tokens v2): cards on the card surface, labels
// in the v2 caption, controls from the shared kit.
import type { CSSProperties, ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { FOCUS, LABEL, TAB, TRACK } from '@/shared/view/ui';

export function BrainCard({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={cn('rounded-xl border border-border bg-card shadow-card', className)} style={style}>
      {children}
    </div>
  );
}

/** Section title: uppercase caption with an optional accent dot (type colour). */
export function SectionHeader({
  title,
  accent,
  right,
  className,
}: {
  title: string;
  accent?: string;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-3 flex min-h-6 items-center justify-between gap-2', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {accent && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: accent }} />}
        <h2 className={cn(LABEL, 'truncate')}>{title}</h2>
      </div>
      {right}
    </div>
  );
}

/** Segmented control (same idiom as the theme-mode selector in Settings). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; title?: string }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn(TRACK, 'inline-flex bg-muted')}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(TAB, 'px-2.5 capitalize aria-checked:bg-card aria-checked:text-foreground aria-checked:shadow-(--shadow-pill)')}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Small toggle chip (e.g. "Archived 3"). */
export function ToggleChip({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={cn(
        'min-h-(--target-min) rounded-full border px-2.5 text-caption font-medium transition-colors duration-(--duration-fast)',
        active
          ? 'border-border-strong bg-muted text-foreground'
          : 'border-border text-muted-foreground hover:border-border-strong hover:text-foreground',
        FOCUS,
      )}
    >
      {children}
    </button>
  );
}

export const EmptyNote = ({ children }: { children: ReactNode }) => (
  <p className="text-ui text-muted-foreground">{children}</p>
);
