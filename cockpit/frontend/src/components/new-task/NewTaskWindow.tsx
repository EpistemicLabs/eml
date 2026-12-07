// The New task window (note new-task-window-change-list; mockups row "New task v3.1": NT31WithMe, NT31Alone,
// NT31Later, NT31Create, NT31Existing, NT31Split). One window makes a task and starts it: With me (a session of your
// own, now), Agent alone (now or at a time) or Only create. It opens from every place that makes or starts a task,
// each filling in what it knows (openNewTask in lib/new-task.ts): the sidebar, the empty pane, the Brain, a task's
// Start · Hand over… · add time · Advance task · + Add step, Review's + New task, a follow-up and a split.
// A field that must be filled in is always in view; More holds only Part of and After. The owner is always you and is
// not shown. Space and Mission sit at the top. What it sends: lib/new-task.ts.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Folder, Loader2 } from 'lucide-react';

import { useAgentChoice } from '@/components/agent-picker/AgentPicker';
import { choiceValue, entryOf, parseChoice } from '@/components/agent-picker/agent-options';
import { tellStartProblem } from '@/components/command-palette/openTask';
import { brainPost } from '@/lib/api';
import {
  actionLabel, CHECKPOINTS, createBody, type Checkpoint, doneText, type Draft, existingHandOver, fieldsFor, kindOf, missing,
  modeLine, modesFor, NEW_TASK_EVENT, type NewTaskMode, type NewTaskPrefill, type Picked, PRIORITIES, type Priority, RELATION_WORD,
  type Relation, repeating, scheduleOf, shortName, TITLES, type When,
} from '@/lib/new-task';
import { projectIdOfBrain } from '@/lib/project-lead';
import { SPACE_HEADER } from '@/lib/space-fetch';
import { draftSplit, splitContext, splitOff, type SplitContext, type SplitRelation } from '@/lib/split';
import {
  agentName, type BoardTask, createTask, handOver, newOpId, OPEN_STATUSES, ownAgent, snoozeLabel, snoozeTimes, startTaskSession,
  stateName, TASK_GOAL_MAX, TASK_NAME_MAX, TASK_PROVIDERS, taskName, undo, useTaskBoard, BOARD_KEY,
} from '@/lib/task-board';
import { durationMs } from '@/lib/time';
import { inputStamp, useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { BUTTON, Dialog, DialogContent, DialogTitle, FOCUS, LINK, Menu, type MenuItem, PRIMARY } from '@/shared/view/ui';
import { Toast, type ToastMessage } from '@/shared/view/ui/Toast';
import {
  activateDesk, addPaneToDesk, addWorkerPane, ensureDeskBySlug, getDesks, isEmptyPane, removePane, useActiveDeskId, useActiveSpaceId, useDesks,
} from '@/stores/usePaneStore';
import { paneSpaceKey, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { setTopView } from '@/stores/useTopViewStore';
import { useQueryClient } from '@tanstack/react-query';
import type { Project } from '@/types/app';

const LAST_PROJECT_KEY = 'cockpit-new-session-project';
const NEW_DESK = '__new';
/** How long the page waits for a With me session's pane before it gives up making room for it. */
const PANE_WAIT_MS = 30_000;

const readLast = (spaceId: string): string | null => { try { return localStorage.getItem(`${LAST_PROJECT_KEY}:${spaceId}`); } catch { return null; } };
const writeLast = (spaceId: string, projectId: string) => { try { localStorage.setItem(`${LAST_PROJECT_KEY}:${spaceId}`, projectId); } catch { /* non-fatal */ } };

/** A chip in the row of choices: a label in the quiet ink, the value, and ▾ when it opens a menu. */
const CHIP = cn('inline-flex size-auto min-h-(--target-min) max-w-full items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-ui text-foreground hover:bg-muted', FOCUS);
function ChipBody({ label, value, menu = true, icon }: { label: string; value: ReactNode; menu?: boolean; icon?: ReactNode }) {
  return (
    <>
      {icon}
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate">{value}</span>
      {menu && <span aria-hidden className="text-muted-foreground">▾</span>}
    </>
  );
}
function PickChip({ label, value, items, icon }: { label: string; value: string; items: MenuItem[]; icon?: ReactNode }) {
  return <Menu label={`${label}: ${value}`} items={items} align="start" className={CHIP}><ChipBody label={label} value={value} icon={icon} /></Menu>;
}
function StaticChip({ label, value, icon }: { label: string; value: ReactNode; icon?: ReactNode }) {
  return <span className={cn(CHIP, 'hover:bg-card')}><ChipBody label={label} value={value} menu={false} icon={icon} /></span>;
}

/** The space's missions (registry projects with a brain project), as the sidebar loads them. */
function useMissions(spaceId: string | null): Project[] | null {
  const [projects, setProjects] = useState<Project[] | null>(null);
  useEffect(() => {
    if (!spaceId) return;
    let current = true;
    setProjects(null);
    void fetch('/api/projects', { headers: { [SPACE_HEADER]: spaceId } })
      .then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((body: { projects?: Project[] }) => {
        if (!current) return;
        const list = (body.projects ?? []).filter((p) => !p.hidden && p.brainStatus !== 'archived');
        const missions = list.filter((p) => p.brainProjectId);
        setProjects(missions.length ? missions : list);
      })
      .catch(() => { if (current) setProjects([]); });
    return () => { current = false; };
  }, [spaceId]);
  return projects;
}

/**
 * Mounted once (the Sidebar): opens on openNewTask(prefill), and says what happened once it sent, with Undo while the
 * host allows it. Every opening starts from its prefill; nothing carries over from the last one.
 */
export function NewTaskWindow({ onOpened }: { onOpened?: () => void }) {
  const [prefill, setPrefill] = useState<NewTaskPrefill | null>(null);
  const [opening, setOpening] = useState(0);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const client = useQueryClient();
  useEffect(() => {
    const onOpen = (e: Event) => { setPrefill((e as CustomEvent<NewTaskPrefill>).detail ?? {}); setOpening((n) => n + 1); onOpened?.(); };
    window.addEventListener(NEW_TASK_EVENT, onOpen);
    return () => window.removeEventListener(NEW_TASK_EVENT, onOpen);
  }, [onOpened]);
  const say = useCallback((text: string, opId?: string, until?: string, afterUndo?: () => void) => {
    const refresh = () => void client.invalidateQueries({ queryKey: BOARD_KEY });
    refresh();
    setToast({
      id: crypto.randomUUID(), text, until, ms: durationMs('--duration-toast'),
      ...(opId && until ? { action: { label: 'Undo', run: () => { void undo(opId).then((u) => { refresh(); if (!u.ok) { say(u.message); return; } afterUndo?.(); say('Undone.'); }); } } } : {}),
    });
  }, [client]);
  return (
    <>
      <Dialog open={prefill !== null} onOpenChange={(open) => { if (!open) setPrefill(null); }}>
        <DialogContent aria-labelledby="new-task-title" className="glass-thick flex max-h-full w-full max-w-dialog flex-col overflow-y-auto rounded-2xl shadow-modal">
          {prefill && <NewTaskForm key={opening} prefill={prefill} onClose={() => setPrefill(null)} say={say} />}
        </DialogContent>
      </Dialog>
      {/* Mounted only while it says something: the board under it has its own toast, and one live region at a time is read out. */}
      {toast && <Toast message={toast} onDone={(id) => setToast((t) => (t?.id === id ? null : t))} />}
    </>
  );
}

type Say = (text: string, opId?: string, until?: string, afterUndo?: () => void) => void;

function NewTaskForm({ prefill, onClose, say }: { prefill: NewTaskPrefill; onClose: () => void; say: Say }) {
  const kind = kindOf(prefill);
  const { data: board } = useTaskBoard();
  const spaces = useSpaces();
  const activeKey = useActiveSpaceId();
  const desks = useDesks();
  const activeDeskId = useActiveDeskId();
  const { zone } = useTimeZone();
  const agentChoice = useAgentChoice();
  const now = useMemo(() => Date.now(), []);

  // ── the task being started (existing) ──
  const existingId = prefill.existing?.taskId;
  const existing: BoardTask | undefined = existingId ? board?.tasks.find((t) => t.id === existingId) ?? prefill.existing?.task : undefined;

  // ── space and mission ──
  const initialSpace = prefill.existing?.spaceId ?? prefill.spaceId ?? spaces.find((s) => paneSpaceKey(s) === activeKey)?.id ?? spaces[0]?.id ?? '';
  const [spaceId, setSpaceId] = useState(initialSpace);
  const space: SpaceInfo | undefined = spaces.find((s) => s.id === spaceId) ?? spaces.find((s) => paneSpaceKey(s) === activeKey) ?? spaces[0];
  // The space it goes to: one the page knows, else the one asked for (a space the page has not loaded yet).
  const sid = space?.id ?? spaceId;
  const boardSpace = board?.spaces.find((s) => s.id === sid);
  const missions = useMissions(sid || null);
  const [projectId, setProjectId] = useState(prefill.projectId ?? prefill.split?.projectId ?? (existing?.project ? projectIdOfBrain(existing.project) : ''));
  useEffect(() => {
    if (!missions || !sid) return;
    // Kept when it is in the list, or when there is no list to pick from (the host will say if it is wrong).
    if (missions.some((p) => p.projectId === projectId) || (missions.length === 0 && projectId)) return;
    const last = readLast(sid);
    setProjectId(missions.some((p) => p.projectId === last) ? last ?? '' : missions[0]?.projectId ?? '');
    // Only a new list (another space) picks again; a pick by hand stays.
  }, [missions, sid]);
  const mission = missions?.find((p) => p.projectId === projectId);

  // ── who and on what ──
  const agents = useMemo(() => {
    const list = boardSpace?.agents ?? [];
    const first = existing?.delegate ?? existing?.handTo;
    return first && list.includes(first) ? [first, ...list.filter((a) => a !== first)] : list;
  }, [boardSpace, existing]);
  const own = ownAgent(boardSpace);
  const [delegate, setDelegate] = useState('');
  // An existing task keeps its agent, or the one Work on it now released (handTo); else the space's own agent.
  const preferred = existing?.delegate ?? existing?.handTo;
  const agent = delegate || (preferred && agents.includes(preferred) ? preferred : own && agents.includes(own) ? own : agents[0] ?? '');
  const agentWord = agentName(agent || undefined);

  const [mode, setMode] = useState<NewTaskMode>(prefill.mode ?? prefill.existing?.mode ?? (prefill.existing ? 'alone' : 'with_me'));
  const [when, setWhen] = useState<When>(prefill.existing?.when === 'schedule' ? 'tomorrow' : 'now');
  const times = snoozeTimes(now, zone);
  const stamps = { tomorrow: inputStamp(Date.parse(times.tomorrow), zone), monday: inputStamp(Date.parse(times.monday), zone) };
  const [picked, setPicked] = useState<Picked>(stamps.tomorrow);
  const [checkpoint, setCheckpoint] = useState<Checkpoint>((existing?.checkpoint as Checkpoint | undefined) ?? 'after');
  const [sameSession, setSameSession] = useState(false);
  const [provider, setProvider] = useState(existing?.provider ?? '');
  const [fresh, setFresh] = useState(false);
  const [priority, setPriority] = useState<Priority>('normal');
  const [due, setDue] = useState('');

  // ── desk (With me) ──
  const fromPane = prefill.paneId ?? null;
  const spaceDesks = desks.filter((d) => d.spaceId === (space ? paneSpaceKey(space) : null));
  const [deskId, setDeskId] = useState(prefill.deskId ?? (spaceDesks.some((d) => d.id === activeDeskId) ? activeDeskId : spaceDesks[0]?.id ?? NEW_DESK));
  const desk = desks.find((d) => d.id === deskId);

  // ── what it is ──
  const [text, setText] = useState(prefill.text ?? '');
  const [goal, setGoal] = useState(prefill.goal ?? '');
  const [partOf, setPartOf] = useState(prefill.partOf ?? null);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [another, setAnother] = useState(false);

  // ── split ──
  const split = prefill.split;
  const [brief, setBrief] = useState(split?.offered?.brief ?? '');
  const [drafting, setDrafting] = useState(Boolean(split && !split.offered));
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [context, setContext] = useState<SplitContext | null>(null);
  const [relation, setRelation] = useState<SplitRelation>(split?.offered?.relation ?? 'spun');
  const [onto, setOnto] = useState<string | null>(null);
  useEffect(() => {
    if (!split) return;
    let current = true;
    const pickOnto = (found: SplitContext | null, wanted: string | null | undefined) => {
      if (wanted && found?.openTasks?.some((t) => t.id === wanted)) setOnto(wanted);
    };
    const pickProject = (found: SplitContext | null, wanted: string | null | undefined) => {
      const w = (wanted ?? '').toLowerCase();
      const match = found?.projects.find((p) => p.id.toLowerCase() === w || p.name.toLowerCase() === w);
      if (match) setProjectId(match.id);
    };
    if (split.offered) {
      const offered = split.offered;
      void splitContext(split.sessionId, offered.title).then((found) => {
        if (!current) return;
        setContext(found);
        pickOnto(found, offered.existingTaskId ?? found?.matchTaskId);
        pickProject(found, offered.projectId);
      });
      if (!text) setText(offered.title);
      return () => { current = false; };
    }
    void splitContext(split.sessionId).then((found) => { if (current && found) setContext((prev) => prev ?? found); });
    void draftSplit(split.sessionId, split.upTo).then((answer) => {
      if (!current) return;
      if (answer.context) setContext(answer.context);
      if (answer.ok) {
        setText((t) => t || answer.draft.title);
        setRelation(answer.draft.relation);
        pickProject(answer.context, answer.draft.projectId);
        setBrief((b) => b || answer.draft.brief);
        pickOnto(answer.context, answer.context.matchTaskId);
      } else setDraftNote(`${answer.message.replace(/[.!?]?$/, '.')} Write the brief yourself.`);
      setDrafting(false);
    });
    return () => { current = false; };
  }, [split]);

  // ── sending ──
  const [opId, setOpId] = useState(() => prefill.existing?.advance?.opId ?? newOpId());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const advance = prefill.existing?.advance;
  const fields = fieldsFor(mode, when);
  // Advance task alone runs the task-run skill on the host at once: no time and no checkpoint to pick.
  const advanceAlone = Boolean(advance) && mode === 'alone';
  const modes = onto ? modesFor('existing') : modesFor(kind);
  const takeOver = Boolean(existing?.ownSession);
  const continuable = existing?.ownSession?.continues === true;
  const question = existing?.group === 'asked' ? existing.waitingOn?.why : undefined;
  const schedule = fields.when && !advanceAlone ? scheduleOf(when, stamps, picked, existing?.schedule?.crons?.length ? existing.schedule.time_zone ?? 'UTC' : zone) : undefined;
  const lacking = kind === 'existing'
    ? missing('existing', { text: '', goal, projectId, mode: advanceAlone ? 'with_me' : mode }, existing?.goal)
    : kind === 'split' && !onto && !brief.trim() ? (drafting ? 'The brief is being written…' : 'Write the brief: what the new session needs to know.') : missing(kind, { text, goal, projectId: projectId || (kind === 'split' ? 'chat' : ''), mode: onto ? 'with_me' : mode });
  const ready = !lacking && !sending && (mode === 'only' || Boolean(agent) || mode === 'with_me') && (kind !== 'existing' || Boolean(existing));

  /** Make room for a With me session: the empty pane it was asked from (or a new desk's starter pane) goes once it shows. */
  const makeRoom = (sessionId: string, emptyPaneId: string | null) => {
    if (!emptyPaneId) return;
    const until = Date.now() + PANE_WAIT_MS;
    const tick = window.setInterval(() => {
      const shown = getDesks().some((d) => d.panes.some((p) => p.sessionId === sessionId));
      if (shown) {
        const pane = getDesks().flatMap((d) => d.panes).find((p) => p.id === emptyPaneId);
        if (pane && isEmptyPane(pane)) removePane(emptyPaneId);
      }
      if (shown || Date.now() > until) window.clearInterval(tick);
    }, 250);
  };

  /** The desk a With me session opens on: the one picked, or a new one named after the task. */
  const deskFor = (name: string): { id: string; starter: string | null } => {
    if (deskId !== NEW_DESK) return { id: deskId, starter: fromPane };
    const id = ensureDeskBySlug(`task-${name}`, { name });
    const made = getDesks().find((d) => d.id === id);
    return { id, starter: made && made.panes.length === 1 && isEmptyPane(made.panes[0]) ? made.panes[0].id : null };
  };

  const draft = (deskIdNow: string): Draft => ({
    text, goal, spaceId: sid, projectId, mode, delegate: agent, deskId: deskIdNow, when, schedule, checkpoint, sameSession,
    provider: mode === 'with_me' ? agentChoice.choice?.provider ?? '' : provider,
    model: mode === 'with_me' ? agentChoice.choice?.model ?? '' : '',
    priority, due,
    partOf: partOf ? { taskId: partOf.taskId, relation: partOf.relation } : null,
    derivedFrom: prefill.derivedFrom?.id ?? null,
    dependsOn,
  });

  const showSession = (deskIdNow: string) => { setTopView('desks'); activateDesk(deskIdNow); };

  const submitNew = async () => {
    const name = shortName(text);
    const target = mode === 'with_me' ? deskFor(name) : null;
    const answer = await createTask(createBody(draft(target?.id ?? ''), opId));
    if (!answer.ok) { setError(answer.message); return false; }
    if (space && projectId) writeLast(space.id, projectId);
    if (target && answer.sessionId) { makeRoom(answer.sessionId, target.starter); showSession(target.id); }
    say(doneText(mode, when, agentWord, name), answer.opId, answer.undoUntil);
    return true;
  };

  const submitExisting = async (task: BoardTask) => {
    const name = taskName(task);
    if (advance) {
      if (mode === 'with_me') {
        const target = deskFor(advance.title);
        void startTaskSession(task, { projectId: advance.projectId, prompt: advance.prompt, promptByUser: advance.promptByUser, title: advance.title, deskId: target.id }).then((outcome) => {
          tellStartProblem(outcome, advance.title);
          if (outcome.kind === 'started' && outcome.sessionId) makeRoom(outcome.sessionId, target.starter);
        });
        showSession(target.id);
        say(`Started: ${name}. Its chat opens in a moment.`);
        return true;
      }
      const res = await fetch('/api/tasks/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId, projectId: advance.projectId, prompt: advance.prompt, promptByUser: advance.promptByUser, title: advance.title, taskId: task.id }),
      }).catch(() => null);
      if (!res?.ok) {
        const body = await res?.json().catch(() => null) as { error?: { message?: string } } | null;
        setError(body?.error?.message ?? (res ? `The run could not start (HTTP ${res.status}).` : 'The run could not start: the cockpit did not answer.'));
        return false;
      }
      say(`${name} runs on the host, stage by stage.`);
      return true;
    }
    const deskName = deskId === NEW_DESK ? name : desk?.name ?? 'Main';
    const input = existingHandOver(task, draft(''), { fresh, deskName });
    const answer = await handOver(task, input, opId);
    if (!answer.ok) { setError(answer.message); return false; }
    if (input.mode !== 'together') {
      const carried = answer.carriedQuestion ? ' The open question went with it.' : '';
      say(`${input.mode === 'now' ? `Handed to ${agentWord} with checkpoint ${input.checkpoint}. You stay the owner.` : `Scheduled: ${agentWord} starts then.`}${carried}`, answer.opId, answer.undoUntil);
      return true;
    }
    // Work on it now: a session opens on the desk with the brief the host answered with. Take over: its own session.
    const target = deskFor(name);
    const projectOf = task.project ? projectIdOfBrain(task.project) : null;
    if (answer.sessionId) {
      const pane = addPaneToDesk(target.id, { sessionId: answer.sessionId, projectId: projectOf, paneView: 'chat' });
      showSession(target.id);
      say(`Taken over: its session is open in desk ${deskName}.`, answer.opId, answer.undoUntil, () => removePane(pane));
      return true;
    }
    const pane = projectOf ? addWorkerPane({
      fromSessionId: null, projectId: projectOf, title: name, deskId: target.id, taskId: task.id,
      prompt: [answer.brief, `Work on task ${task.id} ("${name}") together with the user, who owns it. Start by saying where it stands and what you would do next. When the work is done, hand it over for review; close the task only when the user tells you to.`,
        task.reopenedWith?.length ? `The task was reopened. These closed with it and are not back yet: ${task.reopenedWith.map((i) => `${i.type} ${i.title ?? i.id} (${i.id})`).join('; ')}. Ask the user which still hold, and bring those back with eml_update status active.` : null,
      ].filter(Boolean).join('\n\n'),
      ...(space ? { spaceId: paneSpaceKey(space) } : {}),
    }) : null;
    if (pane && target.starter) removePane(target.starter);
    showSession(target.id);
    say(`Opened in desk ${deskName}.`, answer.opId, answer.undoUntil, () => { if (pane) removePane(pane); });
    return true;
  };

  const submitSplit = async () => {
    if (!split) return false;
    const title = text.trim();
    const handing = mode === 'alone' && !onto;
    const answer = await splitOff(split.sessionId, {
      title, brief: brief.trim(), relation, when: mode === 'with_me' ? 'now' : 'park', projectId: projectId || split.projectId,
      ...(onto ? { existingTaskId: onto } : {}),
      ...(handing ? { handOver: { mode: when === 'now' ? 'now' : 'schedule', delegate: agent, checkpoint, ...(schedule ? { schedule } : {}), ...(goal.trim() ? { goal: goal.trim() } : {}), ...(provider ? { provider } : {}) } } : {}),
    }, opId);
    if (!answer.ok) { setError(answer.message); return false; }
    // What the split's own route does not carry goes onto the task it made: Done when, Priority and Due.
    const extra = {
      ...(!handing && goal.trim() ? { goal: goal.trim() } : {}),
      ...(mode === 'only' && priority !== 'normal' ? { priority } : {}),
      ...(mode === 'only' && due ? { due_date: due } : {}),
    };
    if (answer.taskId && !onto && Object.keys(extra).length) {
      await brainPost(`/task/${answer.taskId}/track`, extra, space?.id).catch(() => say('Split off, but Done when, Priority or Due could not be saved: set them on the task.'));
    }
    split.onDone({ ...answer, title, parked: mode !== 'with_me' });
    return true;
  };

  const submit = async () => {
    if (!ready) return;
    setSending(true);
    setError(null);
    const ok = kind === 'existing' ? await submitExisting(existing!) : kind === 'split' ? await submitSplit() : await submitNew();
    setSending(false);
    if (!ok) return;
    if (kind === 'new' && mode === 'only' && another) {
      // Create another: the window stays with its choices, the text and Done when start empty.
      setText(''); setGoal(''); setOpId(newOpId());
      return;
    }
    onClose();
  };

  // ── menus ──
  const missionItems: MenuItem[] = (missions ?? []).map((p) => ({ label: p.displayName, checked: p.projectId === projectId, onSelect: () => setProjectId(p.projectId) }));
  const splitProjects = context?.projects ?? [];
  const splitMissionItems: MenuItem[] = splitProjects.map((p) => ({ label: p.name, checked: p.id === projectId, onSelect: () => setProjectId(p.id) }));
  const missionName = kind === 'split' ? splitProjects.find((p) => p.id === projectId)?.name ?? mission?.displayName ?? 'This chat\'s' : mission?.displayName ?? (missions === null ? '…' : 'none');
  const whenItems: MenuItem[] = [
    { label: 'Now', checked: when === 'now', onSelect: () => setWhen('now') },
    { label: snoozeLabel('tomorrow', times.tomorrow, zone, now), checked: when === 'tomorrow', onSelect: () => setWhen('tomorrow') },
    { label: snoozeLabel('monday', times.monday, zone, now), checked: when === 'monday', onSelect: () => setWhen('monday') },
    { label: 'Pick a date…', checked: when === 'pick', onSelect: () => setWhen('pick') },
    { label: 'Every weekday…', checked: when === 'weekdays', onSelect: () => setWhen('weekdays') },
    { label: 'Every Monday…', checked: when === 'mondays', onSelect: () => setWhen('mondays') },
  ];
  const whenText = when === 'now' ? 'Now' : when === 'weekdays' ? `Every weekday ${picked.time}` : when === 'mondays' ? `Every Monday ${picked.time}`
    : when === 'pick' ? `${picked.date} ${picked.time}` : snoozeLabel(when, when === 'tomorrow' ? times.tomorrow : times.monday, zone, now);
  const providerName = (id: string) => TASK_PROVIDERS.find(([p]) => p === id)?.[1] ?? 'Default';
  const modelEntry = entryOf(agentChoice.groups, agentChoice.choice);
  const modelItems: MenuItem[] = agentChoice.groups.flatMap((g) => g.entries.map((e) => ({
    label: `${g.label} · ${e.label}`, checked: agentChoice.choice ? choiceValue(agentChoice.choice) === e.value : false,
    onSelect: () => { const c = parseChoice(e.value); if (c) agentChoice.choose(c); },
  })));
  const openTasks = (board?.tasks ?? []).filter((t) => t.spaceId === space?.id && OPEN_STATUSES.has(t.status) && t.id !== existingId);
  const tasksBy = (id: string) => board?.tasks.find((t) => t.id === id);

  const footerHint = kind === 'existing' && !advance ? null
    : mode === 'with_me' ? '⌘↵ to start'
      : mode === 'alone' ? (advanceAlone || when === 'now' ? 'Starts now' : repeating(when) ? `Runs ${whenText.toLowerCase()}` : `First run ${whenText}`)
        : null;
  const primary = kind === 'split' && onto ? 'Add to the task' : kind === 'existing' && mode === 'with_me' && takeOver && !advance ? 'Take over' : actionLabel(kind, mode, when, agentWord);

  return (
    <div
      className="flex flex-col"
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}
    >
      <header className="flex items-center gap-2 pt-3.5 pr-4 pb-1.5 pl-5">
        <DialogTitle id="new-task-title" className="not-sr-only m-0 flex-1 text-heading font-semibold">{TITLES[kind]}</DialogTitle>
        <button type="button" onClick={onClose} aria-label="Close" className={cn(BUTTON, 'min-h-(--target-min) border-transparent px-2 text-muted-foreground')}>×</button>
      </header>
      {split && <p className="m-0 px-5 pb-1 text-ui text-muted-foreground">From the chat{split.chatName ? <> <b className="font-semibold text-foreground">{split.chatName}</b></> : ''}</p>}

      {/* What it is */}
      <div className="flex flex-col gap-1.5 px-5 pt-1">
        {kind === 'existing' && existing ? (
          <>
            <div className="text-body font-semibold">{taskName(existing)}</div>
            <div className="text-ui text-muted-foreground">{[existing.project ? board?.projects.find((p) => p.id === existing.project)?.name ?? existing.project : null, stateName(existing)].filter(Boolean).join(' · ')}</div>
          </>
        ) : kind === 'existing' ? (
          <div className="text-ui text-muted-foreground">Loading the task…</div>
        ) : (
          <textarea
            autoFocus
            rows={kind === 'split' ? 2 : 3}
            value={text}
            maxLength={kind === 'split' ? TASK_NAME_MAX : undefined}
            aria-label={kind === 'split' ? 'Title' : 'What should happen?'}
            placeholder={kind === 'split' ? (drafting ? 'Writing a draft…' : 'What the new topic is') : 'What should happen?'}
            onChange={(e) => setText(e.target.value)}
            className="w-full resize-none bg-transparent p-0 text-(length:--text-field-touch) leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
          />
        )}
        {kind === 'existing' && existing?.goal?.trim() ? (
          <div className="flex gap-2 border-b border-border pt-1.5 pb-2.5 text-ui"><span className="whitespace-nowrap text-muted-foreground">Done when</span><span>{existing.goal}</span></div>
        ) : (kind !== 'split' || !onto) && !advanceAlone && (kind !== 'existing' || mode === 'alone') ? (
          <label className="flex items-center gap-2 border-b border-border pt-1.5 pb-2.5 text-ui text-muted-foreground">
            <span className="whitespace-nowrap">Done when</span>
            <input
              type="text"
              value={goal}
              maxLength={TASK_GOAL_MAX}
              aria-required={fields.goalRequired}
              placeholder={fields.goalRequired ? 'needed: what has to be true at the end' : 'optional: what has to be true at the end'}
              onChange={(e) => setGoal(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-(length:--text-field-touch) text-foreground outline-none placeholder:text-muted-foreground md:text-ui"
            />
          </label>
        ) : null}
      </div>

      {split && (
        <div className="flex flex-col gap-1 px-5 pt-3">
          <span className="text-caption text-muted-foreground" id="split-brief-status" role="status">
            {drafting && <Loader2 aria-hidden data-testid="brief-spinner" className="mr-1 inline size-3 animate-spin" />}
            Brief · {drafting ? 'writing it from the last turns…' : draftNote ?? (split.offered ? 'written by the agent' : 'drafted from the chat; change what is wrong')}
          </span>
          <textarea
            rows={4}
            value={brief}
            aria-label="Brief"
            aria-busy={drafting}
            aria-describedby="split-brief-status"
            placeholder="Goal, what is decided, what is open"
            onChange={(e) => setBrief(e.target.value)}
            className="w-full resize-y rounded-lg border border-border bg-muted/40 px-3 py-2 text-(length:--text-field-touch) text-foreground outline-none focus:border-border-strong md:text-ui"
          />
        </div>
      )}

      {question && (
        <div className="mx-5 mt-3 flex flex-col gap-2 rounded-xl border border-status-you/40 bg-status-you/10 px-3 py-2.5 text-ui">
          <span><b className="text-you-ink">{agentName(existing?.delegate)} asked you something that is still open:</b> {question}</span>
          <span>Answer it first, or go on anyway: the question goes into the brief and stays in the journal.</span>
          {prefill.existing?.onAnswerFirst && <span><button type="button" className={BUTTON} onClick={() => { onClose(); prefill.existing?.onAnswerFirst?.(); }}>Answer first</button></span>}
        </div>
      )}

      {/* Where and who */}
      <div className="flex flex-wrap items-center gap-2 px-5 pt-3.5">
        {kind === 'new' && spaces.length > 1
          ? <PickChip label="Space" value={space?.name ?? '…'} items={spaces.map((s) => ({ label: s.name, checked: s.id === space?.id, onSelect: () => { setSpaceId(s.id); setDelegate(''); setPartOf(prefill.partOf ?? null); setDependsOn([]); } }))} />
          : <StaticChip label="Space" value={space?.name ?? '…'} />}
        {kind === 'new'
          ? <PickChip label="Mission" value={missionName} items={missionItems} icon={<Folder aria-hidden className="size-3.5 text-muted-foreground" />} />
          : kind === 'split' && !onto && splitMissionItems.length > 0
            ? <PickChip label="Mission" value={missionName} items={splitMissionItems} icon={<Folder aria-hidden className="size-3.5 text-muted-foreground" />} />
            : <StaticChip label="Mission" value={kind === 'existing' ? (existing?.project ? board?.projects.find((p) => p.id === existing.project)?.name ?? existing.project : 'none') : missionName} icon={<Folder aria-hidden className="size-3.5 text-muted-foreground" />} />}
        {fields.agent && !(kind === 'split' && onto) && (agents.length > 1
          ? <PickChip label="with" value={agentWord} items={agents.map((a) => ({ label: agentName(a), checked: a === agent, onSelect: () => setDelegate(a) }))} />
          : <StaticChip label="with" value={agents.length ? agentWord : 'no agent in this space'} />)}
        {fields.runsOn === 'model' && agentChoice.choice && (
          <PickChip label="Runs on" value={`${agentChoice.groups.find((g) => g.provider === agentChoice.choice?.provider)?.label ?? agentChoice.choice.provider} · ${modelEntry?.label ?? agentChoice.choice.model ?? 'default'}`} items={modelItems} />
        )}
        {fields.runsOn === 'provider' && !advanceAlone && (
          <PickChip label="Runs on" value={providerName(provider)} items={[{ label: 'Default', checked: provider === '', onSelect: () => setProvider('') }, ...TASK_PROVIDERS.map(([id, label]) => ({ label, checked: provider === id, onSelect: () => setProvider(id) }))]} />
        )}
      </div>

      {(split || (partOf?.fixed && kind === 'new') || prefill.derivedFrom) && (
        <div className="flex flex-wrap items-center gap-2 px-5 pt-2">
          {split && !onto && context && (
            <PickChip label="Part of" value={`${RELATION_WORD[relation]} this chat's task`} items={(['spun', 'sub', 'unrelated'] as SplitRelation[]).filter((r) => r !== 'sub' || context.hasTask).map((r) => ({ label: `${RELATION_WORD[r]} this chat's task`, checked: relation === r, onSelect: () => setRelation(r) }))} />
          )}
          {split && onto && <StaticChip label="Adds to" value={taskName(context?.openTasks?.find((t) => t.id === onto) ?? { title: onto })} />}
          {kind === 'new' && partOf?.fixed && <StaticChip label="Part of" value={`${RELATION_WORD[partOf.relation]} ${partOf.name}`} />}
          {prefill.derivedFrom && <StaticChip label="From" value={prefill.derivedFrom.name} />}
        </div>
      )}

      {/* How */}
      <div className="flex flex-col gap-2 px-5 pt-4">
        <div role="radiogroup" aria-label="How" className={cn('grid gap-0.5 rounded-xl bg-foreground/8 p-0.5', modes.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
          {modes.map(([m, label]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
              className={cn('min-h-(--target-min) rounded-lg px-2 text-ui text-muted-foreground aria-checked:bg-card aria-checked:font-semibold aria-checked:text-foreground aria-checked:shadow-raised', FOCUS)}>
              {label}
            </button>
          ))}
        </div>
        <p className="m-0 text-ui text-muted-foreground">
          {advanceAlone ? 'It runs on the host now and advances the task stage by stage, stopping at each checkpoint.'
            : kind === 'existing' && mode === 'with_me' && takeOver ? `The task's session opens on that desk, and ${agentName(existing?.delegate)} no longer works on it alone.`
              : split && onto ? (mode === 'with_me' ? 'The brief goes to that task; its session opens, or a new one starts.' : 'The brief goes into that task; nothing starts.')
                : modeLine(mode, agentWord)}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-5 pt-3">
        {fields.desk && (fromPane && desk
          ? <StaticChip label="Desk" value={`${desk.name} · this pane`} />
          : <PickChip label="Desk" value={deskId === NEW_DESK ? 'New desk' : desk?.name ?? '…'} items={[...spaceDesks.map((d) => ({ label: d.name, checked: d.id === deskId, onSelect: () => setDeskId(d.id) })), { label: 'New desk for this task', checked: deskId === NEW_DESK, onSelect: () => setDeskId(NEW_DESK) }]} />)}
        {fields.when && !advanceAlone && <PickChip label="When" value={whenText} items={whenItems} />}
        {fields.eachRun && <PickChip label="Each run" value={sameSession ? 'continues the last one' : 'starts fresh'} items={[{ label: 'starts fresh', checked: !sameSession, onSelect: () => setSameSession(false) }, { label: 'continues the last one', checked: sameSession, onSelect: () => setSameSession(true) }]} />}
        {fields.checkpoint && !advanceAlone && <PickChip label="Check with me" value={CHECKPOINTS.find(([c]) => c === checkpoint)?.[1] ?? checkpoint} items={CHECKPOINTS.map(([c, label]) => ({ label, checked: c === checkpoint, onSelect: () => setCheckpoint(c) }))} />}
        {kind === 'existing' && mode === 'alone' && when === 'now' && continuable && !advance && (
          <PickChip label="Session" value={fresh ? 'start fresh' : 'continue the last one'} items={[{ label: 'continue the last one', checked: !fresh, onSelect: () => setFresh(false) }, { label: 'start fresh', checked: fresh, onSelect: () => setFresh(true) }]} />
        )}
        {fields.priority && !(split && onto) && <PickChip label="Priority" value={priority} items={PRIORITIES.map((p) => ({ label: p, checked: p === priority, onSelect: () => setPriority(p) }))} />}
        {fields.due && !(split && onto) && (
          <label className={cn(CHIP, 'focus-within:outline-2 focus-within:outline-ring')}>
            <span className="text-muted-foreground">Due</span>
            <input type="date" aria-label="Due" value={due} min={inputStamp(now, zone).date} onChange={(e) => setDue(e.target.value)} className="bg-transparent text-ui outline-none" />
          </label>
        )}
      </div>
      {fields.when && !advanceAlone && (when === 'pick' || repeating(when)) && (
        <div className="flex flex-wrap items-center gap-2 px-5 pt-2">
          {when === 'pick' && <input type="date" aria-label="Date" value={picked.date} min={inputStamp(now, zone).date} onChange={(e) => setPicked({ ...picked, date: e.target.value })} className={cn(CHIP, 'hover:bg-card')} />}
          <input type="time" aria-label="Time" value={picked.time} onChange={(e) => setPicked({ ...picked, time: e.target.value })} className={cn(CHIP, 'hover:bg-card')} />
          <span className="text-caption text-muted-foreground">{existing?.schedule?.crons?.length && repeating(when) ? `Times of this task are in ${existing.schedule.time_zone ?? 'UTC'}` : zone}</span>
        </div>
      )}

      {/* More: Part of and After */}
      {kind !== 'existing' && !(split && onto) && (
        <div className="flex flex-col gap-2 px-5 pt-3">
          <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className={cn(LINK, 'self-start text-muted-foreground no-underline hover:text-foreground')}>
            More {more ? '▾' : '▸'} <span className="text-caption">{kind === 'split' || partOf?.fixed ? 'After' : 'Part of · After'}{(partOf && !partOf.fixed ? 1 : 0) + dependsOn.length ? ` (${(partOf && !partOf.fixed ? 1 : 0) + dependsOn.length})` : ''}</span>
          </button>
          {more && (
            <div className="flex flex-col gap-2 pb-1">
              {kind === 'new' && !partOf?.fixed && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ui text-muted-foreground">Part of</span>
                  <select aria-label="Part of" value={partOf?.taskId ?? ''} onChange={(e) => { const t = tasksBy(e.target.value); setPartOf(t ? { taskId: t.id, name: taskName(t), relation: partOf?.relation ?? 'sub' } : null); }} className={cn(CHIP, 'max-w-64 hover:bg-card')}>
                    <option value="">nothing (a task of its own)</option>
                    {openTasks.map((t) => <option key={t.id} value={t.id}>{taskName(t)}</option>)}
                  </select>
                  {partOf && (
                    <select aria-label="How it relates" value={partOf.relation} onChange={(e) => setPartOf({ ...partOf, relation: e.target.value as Relation })} className={cn(CHIP, 'hover:bg-card')}>
                      <option value="sub">as a step (it closes only once this is done)</option>
                      <option value="spun">spun off (linked, on its own)</option>
                    </select>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ui text-muted-foreground">After</span>
                {dependsOn.map((id) => (
                  <button key={id} type="button" onClick={() => setDependsOn((d) => d.filter((x) => x !== id))} aria-label={`Remove ${taskName(tasksBy(id) ?? { title: id })}`} className={CHIP}>
                    {taskName(tasksBy(id) ?? { title: id })} <span aria-hidden className="text-muted-foreground">×</span>
                  </button>
                ))}
                <select aria-label="Starts after" value="" onChange={(e) => { const id = e.target.value; if (id) setDependsOn((d) => [...d, id]); }} className={cn(CHIP, 'max-w-64 hover:bg-card')}>
                  <option value="">{dependsOn.length ? 'and…' : 'no other task'}</option>
                  {openTasks.filter((t) => !dependsOn.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{taskName(t)}</option>)}
                </select>
              </div>
              {kind === 'split' && <span className="text-caption text-muted-foreground">A split keeps its own links: After is not sent with it.</span>}
            </div>
          )}
        </div>
      )}

      {(error || (lacking && !sending && lacking.startsWith('An agent'))) && (
        <p role={error ? 'alert' : undefined} className={cn('m-0 px-5 pt-3 text-ui', error ? 'text-stopped-ink' : 'text-muted-foreground')}>{error ?? lacking}</p>
      )}

      <footer className="mt-4 flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
        {kind === 'new' && mode === 'only'
          ? <label className="flex items-center gap-1.5 text-ui text-muted-foreground"><input type="checkbox" checked={another} onChange={(e) => setAnother(e.target.checked)} /> Create another</label>
          : footerHint && <span className="text-caption text-muted-foreground">{footerHint}</span>}
        <span className="flex-1" />
        {split && context?.openTasks?.length ? (
          onto
            ? <button type="button" className={BUTTON} onClick={() => setOnto(null)}>A new task instead</button>
            : (
              <Menu label="Add to an existing task…" align="end" className={cn(BUTTON, 'size-auto px-3 text-foreground')}
                items={context.openTasks.map((t) => ({ label: `${taskName(t)}${t.id === context.matchTaskId ? ' (looks like this one)' : ''}`, onSelect: () => { setOnto(t.id); if (mode === 'alone') setMode('with_me'); } }))}>
                Add to an existing task…
              </Menu>
            )
        ) : null}
        <button type="button" className={BUTTON} onClick={onClose}>Cancel</button>
        <button type="button" className={PRIMARY} onClick={() => void submit()} disabled={!ready} title={lacking ?? undefined}>{sending ? 'Sending…' : primary}</button>
      </footer>
    </div>
  );
}
