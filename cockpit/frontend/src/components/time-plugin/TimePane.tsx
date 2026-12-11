// The `time` pane view (task cockpit-plugin-time-tracking): the user's time at
// the cockpit, today and over the week, across its spaces — per space, when
// there are several, then per project; under a project the
// sessions and tasks it went to, and next to it the time the agents ran (their
// own column: agents run side by side, so it is no part of the user's total).
// Data: GET /api/plugins/time (host time-tracking.ts), fed by useTimeBeat.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, ChevronRight, ListTodo, Loader2, Terminal } from 'lucide-react';

import { BrainCard, SectionHeader } from '@/components/brain/ui';
import { cn } from '@/lib/utils';
import { FOCUS, TAB, TRACK } from '@/shared/view/ui';

interface Split {
  user: number;
  agent: number;
}

/** Where a figure belongs (host time-tracking.ts Place); null: the main space, no project. */
interface Place {
  spaceId: string | null;
  projectId: string | null;
}

interface DayTime {
  date: string;
  user: number;
  /** By "<spaceId>/<projectId>". */
  projects: Record<string, Split & Place>;
  tasks: Record<string, Split & Place>;
  sessions: Record<string, Split & Place & { taskId: string | null }>;
}

/** Names as the host found them, each in its own space; '' is the main space. */
interface TimeNames {
  spaces: Record<string, string>;
  projects: Record<string, string | null>;
  tasks: Record<string, string | null>;
  sessions: Record<string, string | null>;
}

interface TimeAnswer {
  days: DayTime[];
  names: TimeNames;
}

const samePlace = (a: Place, b: Place) => (a.spaceId ?? '') === (b.spaceId ?? '') && a.projectId === b.projectId;

const DAYS = 7;

/** 0:42 → "42m", 3:05 → "3h 05m"; under a minute "<1m". */
export function formatSeconds(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return seconds > 0 ? '<1m' : '0m';
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** The days' figures added up into one. */
export function sumDays(days: DayTime[]): DayTime {
  const total: DayTime = { date: '', user: 0, projects: {}, tasks: {}, sessions: {} };
  const addTo = <T extends Split>(into: Record<string, T>, from: Record<string, T>) => {
    for (const [id, split] of Object.entries(from)) {
      const row = (into[id] ??= { ...split, user: 0, agent: 0 });
      row.user += split.user;
      row.agent += split.agent;
    }
  };
  for (const day of days) {
    total.user += day.user;
    addTo(total.projects, day.projects);
    addTo(total.tasks, day.tasks);
    addTo(total.sessions, day.sessions);
  }
  return total;
}

export function TimePane() {
  const time = useQuery({
    queryKey: ['plugin-time', DAYS],
    queryFn: async (): Promise<TimeAnswer> => {
      const res = await fetch(`/api/plugins/time?days=${DAYS}`);
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
      return body as TimeAnswer;
    },
    refetchInterval: 30_000,
  });
  const [range, setRange] = useState<'today' | 'week'>('today');

  if (!time.data) {
    return (
      <div className="flex h-full items-center justify-center text-body text-muted-foreground">
        {time.error ? time.error.message : <Loader2 className="h-4 w-4 animate-spin" />}
      </div>
    );
  }
  const { days, names } = time.data;
  const shown = range === 'today' ? days[days.length - 1] : sumDays(days);
  const agentTotal = Object.values(shown.projects).reduce((sum, p) => sum + p.agent, 0);
  const rows = Object.entries(shown.projects).sort(([, a], [, b]) => b.user - a.user || b.agent - a.agent);
  // One card per space, the most time first; with a single space the card is just "Projects".
  const spaces = [...new Set(rows.map(([, p]) => p.spaceId ?? ''))]
    .map((spaceId) => ({ spaceId, rows: rows.filter(([, p]) => (p.spaceId ?? '') === spaceId) }))
    .sort((a, b) => b.rows.reduce((n, [, p]) => n + p.user, 0) - a.rows.reduce((n, [, p]) => n + p.user, 0));

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-3">
        <BrainCard className="p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-ui text-muted-foreground">{range === 'today' ? 'Today at the cockpit' : `Last ${DAYS} days at the cockpit`}</div>
              <div className="mt-1 text-display font-semibold tracking-title tabular-nums">{formatSeconds(shown.user)}</div>
              <div className="mt-1 flex items-center gap-1.5 text-ui text-muted-foreground">
                <Bot className="h-3.5 w-3.5" /> Agents ran {formatSeconds(agentTotal)}
              </div>
            </div>
            <div className={cn(TRACK, 'bg-muted')}>
              {(['today', 'week'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setRange(value)}
                  className={cn(TAB, range === value && 'bg-card text-foreground shadow-(--shadow-pill)')}
                >
                  {value === 'today' ? 'Today' : `${DAYS} days`}
                </button>
              ))}
            </div>
          </div>
          {range === 'week' && <WeekBars days={days} />}
        </BrainCard>

        {spaces.length === 0 && (
          <BrainCard className="p-3 text-body text-muted-foreground">Nothing counted yet. The clock runs while you work in the cockpit.</BrainCard>
        )}
        {spaces.map((space) => (
          <BrainCard key={space.spaceId} className="p-3">
            <SectionHeader
              title={spaces.length > 1 ? names.spaces[space.spaceId] ?? 'Space' : 'Projects'}
              right={<span className="flex gap-4 text-caption text-muted-foreground"><span className="w-16 text-right">You</span><span className="w-16 text-right">Agents</span></span>}
              className="mb-1.5"
            />
            {space.rows.map(([key, split]) => (
              <ProjectRow
                key={key}
                name={split.projectId ? names.projects[key] ?? split.projectId : 'No project'}
                split={split}
                day={shown}
                names={names}
              />
            ))}
          </BrainCard>
        ))}
      </div>
    </div>
  );
}

function WeekBars({ days }: { days: DayTime[] }) {
  const max = Math.max(...days.map((d) => d.user), 1);
  return (
    <div className="mt-4 flex h-24 items-end gap-2">
      {days.map((day) => (
        <div key={day.date} className="flex flex-1 flex-col items-center gap-1" title={`${day.date}: ${formatSeconds(day.user)}`}>
          <div className="flex w-full flex-1 items-end">
            <div className="w-full rounded-sm bg-mark" style={{ height: `${(day.user / max) * 100}%`, minHeight: day.user > 0 ? 'var(--size-time-bar-min)' : 0 }} />
          </div>
          <div className="text-caption text-muted-foreground">
            {new Date(`${day.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}
          </div>
        </div>
      ))}
    </div>
  );
}

function Figures({ split }: { split: Split }) {
  return (
    <span className="flex shrink-0 gap-4 text-body tabular-nums">
      <span className="w-16 text-right">{formatSeconds(split.user)}</span>
      <span className="w-16 text-right text-muted-foreground">{formatSeconds(split.agent)}</span>
    </span>
  );
}

function ProjectRow({ name, split, day, names }: {
  name: string;
  split: Split & Place;
  day: DayTime;
  names: TimeNames;
}) {
  const [open, setOpen] = useState(false);
  const byTime = <T extends Split>(rows: Array<[string, T]>) => rows.sort(([, a], [, b]) => b.user + b.agent - (a.user + a.agent));
  const tasks = byTime(Object.entries(day.tasks).filter(([, t]) => samePlace(t, split)));
  const sessions = byTime(Object.entries(day.sessions).filter(([, s]) => samePlace(s, split)));
  const hasDetail = tasks.length > 0 || sessions.length > 0;
  return (
    <div>
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => setOpen((o) => !o)}
        className={cn('flex min-h-(--target-min) w-full items-center gap-2 rounded-md px-1 py-1 text-left transition-colors duration-(--duration-fast) hover:bg-(--color-v2-hover) disabled:hover:bg-transparent', FOCUS)}
      >
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast)', open && 'rotate-90', !hasDetail && 'invisible')} />
        <span className="min-w-0 flex-1 truncate text-body">{name}</span>
        <Figures split={split} />
      </button>
      {open && (
        <div className="mb-1 ml-6 space-y-0.5">
          {tasks.map(([id, task]) => <DetailRow key={id} icon={ListTodo} label={names.tasks[id] ?? 'Task'} split={task} />)}
          {sessions.map(([id, session]) => (
            <DetailRow key={id} icon={Terminal} label={names.sessions[id] ?? 'Session'} split={session} />
          ))}
        </div>
      )}
    </div>
  );
}

function DetailRow({ icon: Icon, label, split }: { icon: typeof Terminal; label: string; split: Split }) {
  return (
    <div className="flex items-center gap-2 px-1 py-1 text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-body">{label}</span>
      <Figures split={split} />
    </div>
  );
}
