// Small pieces the new Tasks page's board, list and routines share: a column's glyph, the mission, the worker chip.
// Tokens only (components/ holds no literal values).
import { CircleCheck, CircleDashed, CirclePause, CirclePlay, Clock, Flag, Hourglass, Sparkle, User } from 'lucide-react';

import { cn } from '@/lib/utils';

import type { V2Column, Worker } from './tasksModel';

/** Each column's glyph (decision tasks-six-columns-open-scheduled): hourglass, play, clock, dashed ring, pause, check. */
const GLYPHS = { waiting: Hourglass, running: CirclePlay, scheduled: Clock, open: CircleDashed, parked: CirclePause, done: CircleCheck } as const;

export function ColumnGlyph({ column }: { column: V2Column }) {
  const Icon = GLYPHS[column];
  return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />;
}

/** The mission as plain text with the flag icon, no chip (decision tasks-card-fields-v2). */
export function Mission({ name, className }: { name: string; className?: string }) {
  if (!name) return <span className={className} />;
  return (
    <span title={`Mission: ${name}`} className={cn('inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-ui text-muted-foreground', className)}>
      <Flag aria-hidden className="size-3 shrink-0 text-(--color-v2-faint)" strokeWidth={1.8} />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

/** Who works on it, as one chip: a person icon for a person, an agent icon for an agent. */
export function WorkerChip({ worker }: { worker: Worker | null }) {
  if (!worker) return null;
  const Icon = worker.kind === 'agent' ? Sparkle : User;
  return (
    <span title={`${worker.kind === 'agent' ? 'Agent' : 'Person'}: ${worker.name}`}
      className="inline-flex h-5 max-w-full min-w-0 items-center gap-1 rounded-full bg-muted pr-2 pl-1.5 text-caption font-medium whitespace-nowrap text-foreground">
      <Icon aria-hidden className="size-3 shrink-0 text-(--color-v2-faint)" strokeWidth={1.8} />
      <span className="min-w-0 truncate">{worker.name}</span>
    </span>
  );
}

/** The red "!" before a stuck task's note. */
export function Bang() {
  return <b aria-hidden className="font-bold text-stopped-ink">!</b>;
}
