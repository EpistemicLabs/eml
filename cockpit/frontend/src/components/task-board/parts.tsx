// Small pieces the task board's views share (tokens v2 only: components/task-board holds no literal values).
import { ChevronRight, CircleCheck, CircleDashed, CirclePause, CirclePlay, Clock, CornerUpLeft, Flag, Hourglass, Sparkle, User } from 'lucide-react';

import { agentName, type BoardColumn, boardColumnName, type BoardTask } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS, LABEL } from '@/shared/view/ui';

/** The owner (a person) and the agent: who answers for it, who works on it, and whether on its own (autonomous) or with them. */
export function Who({ task, viewer }: { task: Pick<BoardTask, 'owner' | 'agent' | 'mode'>; viewer: string }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {task.owner && (
        <span
          title={`Owner: ${task.owner === viewer ? 'you' : task.owner}`}
          className={cn('inline-grid size-5 place-items-center rounded-full text-caption font-bold', task.owner === viewer ? 'bg-foreground text-background' : 'bg-person-2 text-white')}
        >
          {task.owner.charAt(0).toUpperCase()}
        </span>
      )}
      {task.agent && <AgentBadge handle={task.agent} mode={task.mode} />}
    </span>
  );
}

export function AgentBadge({ handle, mode }: { handle: string; mode?: BoardTask['mode'] }) {
  return (
    <span title={`Agent ${agentName(handle)} · ${mode === 'autonomous' ? 'autonomous' : 'with you'}`} className="inline-flex h-5 items-center gap-1 rounded-full bg-status-agent/12 pl-1 pr-2 text-caption font-semibold text-agent-ink">
      <span aria-hidden className="size-2 rounded-xs bg-status-agent" />
      {agentName(handle)}
    </span>
  );
}

/** Where a task came from: "from <origin task>", as a button when it can be opened. The same task as the origin row of its Related tree. */
export function FromOrigin({ name, onOpen, className }: { name: string; onOpen?: () => void; className?: string }) {
  const body = (
    <>
      <CornerUpLeft aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">from {onOpen ? <span className="underline decoration-border-strong underline-offset-2">{name}</span> : name}</span>
    </>
  );
  const look = cn('flex min-w-0 items-center gap-1 text-caption text-muted-foreground', className);
  return onOpen
    ? <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} title={`Came from: ${name}`} className={cn(look, 'min-h-(--target-min) text-left hover:text-foreground')}>{body}</button>
    : <span title={`Came from: ${name}`} className={look}>{body}</span>;
}

/** A fold's header in a list: what it holds, and Show / Hide. `name` names the button for a screen reader when several folds share a page. */
export function Fold({ label, hint, name, open, onToggle }: { label: string; hint?: string; name?: string; open: boolean; onToggle: () => void }) {
  return (
    <div className={cn(LABEL, 'flex items-center justify-between gap-x-3 border-t border-border bg-muted px-3 py-2')}>
      <span>{label}{hint && <span className="font-normal normal-case tracking-normal"> · {hint}</span>}</span>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-label={name ? `${open ? 'Hide' : 'Show'} ${name}` : undefined} className={cn('min-h-(--target-min) text-ui normal-case tracking-normal text-mark-ink underline underline-offset-2', FOCUS)}>
        {open ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}

/** What the grey unread dot says: answers nobody opened, nothing to do. */
export const unreadLabel = (n: number) => `${n} unread answer${n === 1 ? '' : 's'}, nothing to do`;

/** The Inbox's grey dot for unread answers: never a number, so the count stays what waits for you. */
export function UnreadDot({ count }: { count: number }) {
  return <span role="img" aria-label={unreadLabel(count)} title={unreadLabel(count)} className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />;
}

/** A column's glyph (decision 6430c890): hourglass, play, clock, dashed ring, pause, check. */
const GLYPH: Record<BoardColumn, typeof Hourglass> = { waiting: Hourglass, running: CirclePlay, scheduled: Clock, open: CircleDashed, parked: CirclePause, done: CircleCheck };
export function ColumnGlyph({ column, className }: { column: BoardColumn; className?: string }) {
  const Icon = GLYPH[column];
  return <Icon aria-hidden className={cn('size-3.75 shrink-0 text-muted-foreground', className)} />;
}

/** A column's heading: glyph, name and count; what it holds as its tooltip (decision 71f71ed6). */
export function ColumnHead({ column, count, tip, className }: { column: BoardColumn; count: number; tip: string; className?: string }) {
  return (
    <div title={tip} className={cn('flex items-center gap-2 text-body font-semibold', className)}>
      <ColumnGlyph column={column} />
      <h2 className="m-0 min-w-0 truncate text-body font-semibold">{boardColumnName(column)}</h2>
      <span className="text-caption font-medium tabular-nums text-muted-foreground">{count}</span>
    </div>
  );
}

/** The mission (today a project) as plain text with the flag (decisions ac617fee, 8e98dece). */
export function Mission({ name, className }: { name: string; className?: string }) {
  if (!name) return null;
  return (
    <span title={`Mission: ${name}`} className={cn('flex min-w-0 items-center gap-1 text-caption text-muted-foreground', className)}>
      <Flag aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

/** Who works on it, as one chip: a person or an agent icon and the name, always in full (never cut off). */
export function WorkerChip({ worker, className }: { worker: { id: string; kind: 'person' | 'agent' } | null; className?: string }) {
  if (!worker) return null;
  const Icon = worker.kind === 'agent' ? Sparkle : User;
  return (
    <span title={`${worker.kind === 'agent' ? 'Agent' : 'Works on it'}: ${agentName(worker.id)}`}
      className={cn('inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-muted/60 pl-1.5 pr-2 text-caption font-medium text-foreground', className)}>
      <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span>{agentName(worker.id)}</span>
    </span>
  );
}

/** The red "!": stuck, and it needs the viewer to act (decision 7e319142). */
export function Bang() {
  return <b aria-hidden className="font-bold text-stopped-ink">!</b>;
}

/** A card's or row's time: last activity in one word, or when it starts (with a clock). */
export function BoardTimeLabel({ time, className }: { time: { label: string; future: boolean; title: string } | null; className?: string }) {
  if (!time) return null;
  return (
    <time title={time.title} className={cn('flex shrink-0 items-center gap-1 whitespace-nowrap text-caption tabular-nums text-muted-foreground', className)}>
      {time.future && <Clock aria-hidden className="size-3" />}
      {time.label}
    </time>
  );
}

/** Open's Backlog: the open tasks nobody touched for 4 weeks, folded at the column's end with their own count. */
export function BacklogFold({ count, open, onToggle, className }: { count: number; open: boolean; onToggle: () => void; className?: string }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} title="Open tasks nobody touched for 4 weeks"
      className={cn('flex w-full shrink-0 items-center gap-1.5 text-left text-caption font-medium text-muted-foreground hover:text-foreground', FOCUS, className)}>
      <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 transition-transform duration-(--duration-fast)', open && 'rotate-90')} />
      Backlog <span className="tabular-nums">· {count}</span>
    </button>
  );
}

/**
 * A state section's heading in a list (the List view, the window's left list): a grey band across the full width
 * with the glyph, the name as a label and the count on the right, set off from the rows (as the Inbox's Running, 5b787b23).
 */
export function SectionBand({ column, count, tip, className }: { column: BoardColumn; count: number; tip?: string; className?: string }) {
  return (
    <div title={tip} className={cn(BAND, className)}>
      <ColumnGlyph column={column} className="size-3.5" />
      <h2 className="m-0 min-w-0 flex-1 truncate text-ui font-semibold">{boardColumnName(column)}</h2>
      <span className="text-caption font-medium tabular-nums text-muted-foreground">{count}</span>
    </div>
  );
}

/** A section's band in a list (variant B of the mockup SectionSeparation): a light ground between hairlines, the name in normal case. */
export const BAND = 'flex items-center gap-2 border-y border-border bg-(--color-v2-band) text-foreground';
