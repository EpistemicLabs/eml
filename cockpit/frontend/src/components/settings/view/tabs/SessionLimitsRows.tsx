// Settings › Preferences › Sessions: how much the sessions of this cockpit may
// hold (host limits.json, session-limits.ts). Unlike the rows around them they
// live on the host, not in this browser: they hold for every device.
import { useEffect, useState } from 'react';

import { Select } from '@/shared/view/ui';
import { roomText, rowText, type LineRoom, type LineRow } from '@/lib/waiting-line';

import SettingsRow from '../SettingsRow';

type Limits = { memoryGb: number; idleHours: number; maxRunning: number };
type Answer = { limits: Limits; ceilingUnavailable: string | null; line?: LineRoom & { waiting: LineRow[] } };

// How often the line is read again while the page is open.
const LINE_MS = 10_000;
const LINE_ROWS = 10;

const MEMORY = [0, 1, 1.5, 2, 3, 4, 6, 8];
const IDLE = [0.25, 0.5, 1, 2, 4, 8, 24];
const RUNNING = [0, 4, 6, 8, 10, 12, 16, 20];

const memoryLabel = (gb: number) => (gb === 0 ? 'No ceiling' : `${gb} GB`);
const idleLabel = (hours: number) => (hours < 1 ? `${hours * 60} min` : `${hours} h`);
const runningLabel = (n: number) => (n === 0 ? 'No cap' : String(n));

// A value set outside these lists still shows as itself.
const withValue = (options: number[], value: number) => (options.includes(value) ? options : [...options, value].sort((a, b) => a - b));

export default function SessionLimitsRows() {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const read = async () => {
      if (document.hidden) return;
      const next = await fetch('/api/limits').then(async (res) => (res.ok ? await res.json() as Answer : null)).catch(() => null);
      if (!live) return;
      // After the first read only the line is taken: an answer from before a change must not put a setting back. A host
      // that does not answer has no line to show.
      setAnswer((shown) => (shown ? { ...shown, line: next?.line } : next));
    };
    void read();
    const timer = setInterval(() => void read(), LINE_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);

  const change = async (patch: Partial<Limits>) => {
    setProblem(null);
    const res = await fetch('/api/limits', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).catch(() => null);
    if (res?.ok) { setAnswer(await res.json() as Answer); return; }
    const body = await res?.json().catch(() => null) as { error?: { message?: string } } | null;
    setProblem(body?.error?.message ?? 'Could not save that');
  };

  if (!answer) return null;
  const { limits, ceilingUnavailable, line } = answer;
  const select = (label: string, value: number, options: number[], text: (n: number) => string, key: keyof Limits) => (
    <Select
      value={value}
      onChange={(event) => void change({ [key]: Number(event.target.value) })}
      className="w-36"
      aria-label={label}
    >
      {withValue(options, value).map((n) => <option key={n} value={n}>{text(n)}</option>)}
    </Select>
  );

  return (
    <>
      <SettingsRow
        label="Memory per session"
        description={`A process of a session that goes past this is stopped alone, and the session says so; the rest of the machine keeps running. Applies from the session's next start.${ceilingUnavailable ? ` Not active here: ${ceilingUnavailable}.` : ''}`}
      >
        {select('Memory per session', limits.memoryGb, MEMORY, memoryLabel, 'memoryGb')}
      </SettingsRow>
      <SettingsRow
        label="Stop quiet sessions after"
        description="A session nobody is looking at frees its memory after this long without activity; one with a window open after 2 hours at the least, one waiting on a card after 4. Never mid-turn. A message or opening it resumes it."
      >
        {select('Stop quiet sessions after', limits.idleHours, IDLE, idleLabel, 'idleHours')}
      </SettingsRow>
      <SettingsRow
        label="Sessions running at once"
        description="At the cap, the session quiet longest stops to make room; when all are busy, what the cockpit starts on its own (tasks, workers, scheduled runs, messages to a stopped session) waits in one line, longest waiting first. A session you open or write in yourself never waits."
      >
        {select('Sessions running at once', limits.maxRunning, RUNNING, runningLabel, 'maxRunning')}
      </SettingsRow>
      {line && line.waiting.length > 0 && (
        <div className="py-2.5">
          <div role="status" className="text-body font-medium text-foreground">Waiting for a free place: {line.waiting.length}</div>
          <div className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">
            {roomText(line) ? `Nothing starts now: ${roomText(line)}. Longest waiting first.` : 'A place is free for the next one. Longest waiting first.'}
          </div>
          <ol className="mt-2 list-decimal pl-5 text-ui leading-4.5 text-muted-foreground wrap-anywhere" aria-label="Waiting line">
            {line.waiting.slice(0, LINE_ROWS).map((row) => <li key={row.key}>{rowText(row)}</li>)}
          </ol>
          {line.waiting.length > LINE_ROWS && <div className="mt-1 text-ui text-(--color-v2-faint)">and {line.waiting.length - LINE_ROWS} more</div>}
        </div>
      )}
      {problem && <div role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{problem}</div>}
    </>
  );
}
