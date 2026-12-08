// The folds under an opened task's tree (decision 9b4e0a24, phase 1): alpha's existing parts in six folds, all closed,
// each header its title, a count where there is one and, right-aligned, a hint of what is inside: Goal & description,
// Details, Context, Decisions & notes, linked chats (Slack, WhatsApp), Journal (its newest entry's time).
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';

import { TaskHubBlocks, TaskJournal, useTaskHub } from '@/components/task-sections';
import { autonomyLabel } from '@/lib/autonomy';
import { dueLabel, readable, repeatsText, TASK_PROVIDERS, type BoardTask, when } from '@/lib/task-board';
import type { Engram } from '@/lib/types';
import { cn } from '@/lib/utils';
import { FOCUS, LABEL } from '@/shared/view/ui';

import { TaskThreads } from './TaskThreads';

/** The first line of a text, for a fold's hint. */
const firstLine = (text: string | undefined): string => text?.trim().split('\n')[0]?.trim() ?? '';

export function Fold({ title, count, hint, children }: {
  title: string;
  count?: number;
  /** A short hint of what is inside, right-aligned and cut to one line. */
  hint?: string;
  children: ReactNode;
}) {
  return (
    <details className="group/fold border-b border-border">
      <summary className={cn('flex min-h-(--target-comfortable) cursor-pointer list-none items-center gap-2 rounded text-ui font-medium [&::-webkit-details-marker]:hidden', FOCUS)}>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open/fold:rotate-90" />
        <span className="shrink-0">{title}</span>
        {count !== undefined && <span className="shrink-0 font-normal tabular-nums text-muted-foreground">{count}</span>}
        {hint && <span title={hint} className="ml-auto min-w-0 max-w-(--size-fold-hint) truncate font-normal text-(--color-v2-faint)">{hint}</span>}
      </summary>
      <div className="flex flex-col gap-3 pb-3 pl-5.5">{children}</div>
    </details>
  );
}

/** One row of the Details fold. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className={LABEL}>{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  );
}

export function TaskFolds({ task, engram, projectName, now, nextLook, schedule, broughtBack, relationHref }: {
  task: BoardTask;
  /** The task's engram, once loaded: description, context, stage, tags, provenance, decisions and notes, journal. */
  engram: Engram | undefined;
  projectName: string | undefined;
  now: number;
  /** When someone looks again, with its controls (NextLook); left out on a closed task. */
  nextLook: ReactNode;
  /** A routine's schedule section (ScheduleSection); left out on a closed task. */
  schedule: ReactNode;
  /** A reopened task's decisions and notes that closed with it. */
  broughtBack: ReactNode;
  relationHref: (id: string) => string;
}) {
  const context = typeof engram?.properties?.context === 'string' ? engram.properties.context.trim() : '';
  const due = task.due ? dueLabel(task.due, now) : null;
  // The stage as a plain row (Dominik: no stage bar); the board's, else the engram's.
  const stage = task.stage ?? (typeof engram?.properties?.stage === 'string' ? engram.properties.stage : undefined);
  const provider = task.provider ? TASK_PROVIDERS.find(([id]) => id === task.provider)?.[1] ?? task.provider : null;
  const provenance = engram ? [
    engram.ingested_by && `by ${engram.ingested_by}`,
    engram.created_at && `created ${when(engram.created_at, now)}`,
    engram.model && `model ${engram.model}`,
    engram.harness && `via ${engram.harness}`,
    engram.session_id && `session ${engram.session_id.slice(0, 8)}`,
  ].filter(Boolean).join(' · ') : '';
  const repeats = (task.schedule?.crons?.length ?? 0) > 0 ? repeatsText(task.schedule) : '';
  const detailsHint = [
    stage && `stage ${stage}`, due?.text, task.priority, task.checkpoint && `autonomy ${autonomyLabel(task.checkpoint).toLowerCase()}`,
    repeats && repeats.charAt(0).toLowerCase() + repeats.slice(1),
  ].filter(Boolean).join(' · ');
  const journal = (engram?.entries ?? []).filter((e) => e.kind === 'note' || e.kind === 'change');
  const newest = journal.reduce<string | null>((at, e) => (!at || Date.parse(e.at) > Date.parse(at) ? e.at : at), null);
  return (
    <div className="flex flex-col border-t border-border">
      <Fold title="Goal & description" hint={firstLine(task.goal) || firstLine(engram?.content)}>
        {task.goal && (
          <div aria-label="Goal" className="flex flex-col gap-0.5">
            <span className={LABEL}>Goal</span>
            <span className="text-body">{task.goal}</span>
          </div>
        )}
        {engram?.content && <p className="m-0 whitespace-pre-wrap text-body">{engram.content}</p>}
      </Fold>
      <Fold title="Details" hint={detailsHint}>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-body">
          {nextLook && <Fact label="Next look">{nextLook}</Fact>}
          {due && <Fact label="Due">{due.text}</Fact>}
          {task.priority && <Fact label="Priority">{task.priority}</Fact>}
          {stage && <Fact label="Stage">{stage}</Fact>}
          {task.checkpoint && <Fact label="Autonomy level">{autonomyLabel(task.checkpoint)}</Fact>}
          <Fact label="Space">{task.spaceName} · {projectName ?? (task.project ? readable(task.project) : 'No project')}</Fact>
          {(engram?.tags ?? []).length > 0 && <Fact label="Tags">{engram!.tags.join(', ')}</Fact>}
          {(engram?.subjects ?? []).length > 0 && <Fact label="Subjects">{engram!.subjects.join(', ')}</Fact>}
          {provider && <Fact label="Provider">{provider}</Fact>}
          {provenance && <Fact label="Written">{provenance}</Fact>}
          <Fact label="Id"><span className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums text-caption text-muted-foreground"><span>project.{task.project ?? '–'}</span><span>{task.status}</span><span>{task.id}</span></span></Fact>
        </dl>
        {schedule}
      </Fold>
      {context && (
        <Fold title="Context" hint={firstLine(context)}>
          <p className="m-0 whitespace-pre-wrap text-body">{context}</p>
        </Fold>
      )}
      {engram ? <DecisionsFold engram={engram} broughtBack={broughtBack} relationHref={relationHref} /> : broughtBack && <Fold title="Decisions & notes">{broughtBack}</Fold>}
      <TaskThreads key={`threads-${task.id}`} taskId={task.id} frame={(list, count, title) => <Fold title={title} count={count}>{list}</Fold>} />
      {engram && (
        <Fold title="Journal" count={journal.length} hint={newest ? `newest ${when(newest, now)}` : undefined}>
          <TaskJournal key={`journal-${task.id}`} engram={engram} relationHref={relationHref} bare />
        </Fold>
      )}
    </div>
  );
}

/** Decisions, plan & notes and the bound items of the task (TaskHubBlocks), and what closed with it after a reopen. */
function DecisionsFold({ engram, broughtBack, relationHref }: { engram: Engram; broughtBack: ReactNode; relationHref: (id: string) => string }) {
  const hub = useTaskHub(engram);
  const bound = engram.bound ?? [];
  const count = hub.decisions.length + hub.notes.length + bound.length;
  if (count === 0 && !broughtBack) return null;
  return (
    <Fold title="Decisions & notes" count={count}>
      {/* The tree above shows parent and steps: only the decisions and notes here. */}
      <TaskHubBlocks hub={{ ...hub, parentId: null, children: [] }} relationHref={relationHref} ParentRef={() => null} />
      {bound.length > 0 && (
        <div aria-label="Bound" className="flex flex-col gap-0.5">
          <span className={LABEL}>Bound · closes with the task unless kept</span>
          <ul className="m-0 flex list-none flex-col p-0 text-ui">
            {bound.map((b) => (
              <li key={b.id}>
                <Link to={relationHref(b.id)} className={cn('underline-offset-2 hover:underline', FOCUS)}>{b.type} · {b.title ? readable(b.title) : `${b.id.slice(0, 8)}…`}</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {broughtBack}
    </Fold>
  );
}
