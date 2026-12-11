// The New task window (note new-task-window-change-list; mockups row "New task v3.1": NT31WithMe, NT31Alone,
// NT31Later, NT31Create, NT31Existing, NT31Split). One window makes a task and starts it: With you (a session of your
// own, now), Autonomous (now or at a time) or Only create. It opens from every place that makes or starts a task,
// each filling in what it knows (openNewTask in lib/new-task.ts): the sidebar, the empty pane, the Brain, a task's
// Start · Autonomous… · add time · Advance task · + Add step, Review's + New task, a follow-up and a split.
// A form in blocks under the mode switch: What · Where · How (only what the mode needs) · Optional (Priority, Due, Starts
// after), each field with its label; a line above the buttons says what pressing the primary one does. The owner is
// always you and is not shown. What it sends: lib/new-task.ts.
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

import { useAgentChoice } from '@/components/agent-picker/AgentPicker';
import { choiceValue, entryOf, parseChoice } from '@/components/agent-picker/agent-options';
import { closeSearchWindow, tellStartProblem } from '@/components/search/openTask';
import {
  actionLabel, CHECKPOINTS, createBody, type Checkpoint, doneText, type Draft, existingMode, fieldsFor, kindOf, missing,
  modeLine, modesFor, NEW_TASK_EVENT, NO_MISSION, type NewTaskMode, type NewTaskPrefill, type Picked, PRIORITIES, type Priority, RELATION_WORD,
  type Relation, repeating, scheduleOf, shortName, summaryLine, TITLES, type When,
} from '@/lib/new-task';
import { projectIdOfBrain } from '@/lib/project-lead';
import { SPACE_HEADER } from '@/lib/space-fetch';
import { draftSplit, splitContext, splitOff, type SplitContext, type SplitRelation } from '@/lib/split';
import {
  agentName, autonomousDone, autonomousLaterDone, type BoardTask, createTask, setMode as switchMode, newOpId, OPEN_STATUSES, ownAgent, snoozeLabel, snoozeTimes, startTaskSession,
  stateName, TASK_GOAL_MAX, TASK_NAME_MAX, TASK_PROVIDERS, taskName, undo, useTaskBoard, BOARD_KEY,
} from '@/lib/task-board';
import { durationMs } from '@/lib/time';
import { inputStamp, useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { BUTTON, Dialog, DialogContent, DialogTitle, FOCUS, Input, LABEL, Menu, BUTTON_SM, PRIMARY, Select, Textarea } from '@/shared/view/ui';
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
/** How long the page waits for a With you session's pane before it gives up making room for it. */
const PANE_WAIT_MS = 30_000;

const readLast = (spaceId: string): string | null => { try { return localStorage.getItem(`${LAST_PROJECT_KEY}:${spaceId}`); } catch { return null; } };
const writeLast = (spaceId: string, projectId: string) => { try { localStorage.setItem(`${LAST_PROJECT_KEY}:${spaceId}`, projectId); } catch { /* non-fatal */ } };

/** One row of the form: its label on the left, its field on the right; on a phone the label sits above. */
function Row({ label, id, required, hint, children }: { label: string; id?: string; required?: boolean; hint?: ReactNode; children: ReactNode }) {
  const name = <>{label}{required && <span aria-hidden className="text-stopped-ink"> *</span>}</>;
  return (
    <div className="grid gap-x-3 gap-y-1 sm:grid-cols-(--grid-form-row) sm:items-start">
      {id
        ? <label htmlFor={id} className="text-ui font-medium text-foreground sm:pt-2.5">{name}</label>
        : <span className="text-ui font-medium text-foreground sm:pt-2.5">{name}</span>}
      <div className="flex min-w-0 flex-col gap-1.5">
        {children}
        {hint && <span className="text-caption text-muted-foreground">{hint}</span>}
      </div>
    </div>
  );
}
/** A value the window shows but does not let you change here. */
function Value({ children }: { children: ReactNode }) {
  return <span className="flex min-h-(--target-comfortable) items-center text-body text-foreground">{children}</span>;
}
/** A block of rows under a small heading: What · Where · How. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 px-5 pt-5">
      <h3 id={id} className={cn(LABEL, 'm-0')}>{title}</h3>
      {children}
    </section>
  );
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
    if (projectId === NO_MISSION || missions.some((p) => p.projectId === projectId) || (missions.length === 0 && projectId)) return;
    const last = readLast(sid);
    setProjectId(missions.some((p) => p.projectId === last) || last === NO_MISSION ? last ?? '' : missions[0]?.projectId ?? NO_MISSION);
    // Only a new list (another space) picks again; a pick by hand stays.
  }, [missions, sid]);
  const mission = missions?.find((p) => p.projectId === projectId);

  // ── who and on what ──
  const agents = useMemo(() => {
    const list = boardSpace?.agents ?? [];
    const first = existing?.agent;
    return first && list.includes(first) ? [first, ...list.filter((a) => a !== first)] : list;
  }, [boardSpace, existing]);
  const own = ownAgent(boardSpace);
  const [chosenAgent, setChosenAgent] = useState('');
  // An existing task keeps its agent; else the space's own agent.
  const preferred = existing?.agent;
  const agent = chosenAgent || (preferred && agents.includes(preferred) ? preferred : own && agents.includes(own) ? own : agents[0] ?? '');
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

  // ── desk (With you) ──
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
  // Onto a task that exists: its brief goes there now (With you) or into its journal (Only create); its mode is switched from the task.
  const modes = onto ? modesFor('split').filter(([m]) => m !== 'alone') : modesFor(kind);
  const takeOver = Boolean(existing?.ownSession);
  const continuable = existing?.ownSession?.continues === true;
  const question = existing?.group === 'asked' ? existing.waitingOn?.why : undefined;
  const schedule = fields.when && !advanceAlone ? scheduleOf(when, stamps, picked, existing?.schedule?.crons?.length ? existing.schedule.time_zone ?? 'UTC' : zone) : undefined;
  const lacking = kind === 'existing'
    ? missing('existing', { text: '', goal, projectId, mode: advanceAlone ? 'with_me' : mode }, existing?.goal)
    : kind === 'split' && !onto && !brief.trim() ? (drafting ? 'The brief is being written…' : 'Write the brief: what the new session needs to know.') : missing(kind, { text, goal, projectId: projectId || (kind === 'split' ? 'chat' : ''), mode: onto ? 'with_me' : mode });
  const ready = !lacking && !sending && (mode === 'only' || Boolean(agent) || mode === 'with_me') && (kind !== 'existing' || Boolean(existing));

  /** Make room for a With you session: the empty pane it was asked from (or a new desk's starter pane) goes once it shows. */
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

  /** The desk a With you session opens on: the one picked, or a new one named after the task. */
  const deskFor = (name: string): { id: string; starter: string | null } => {
    if (deskId !== NEW_DESK) return { id: deskId, starter: fromPane };
    const id = ensureDeskBySlug(`task-${name}`, { name });
    const made = getDesks().find((d) => d.id === id);
    return { id, starter: made && made.panes.length === 1 && isEmptyPane(made.panes[0]) ? made.panes[0].id : null };
  };

  const draft = (deskIdNow: string): Draft => ({
    text, goal, spaceId: sid, projectId, mode, agent, deskId: deskIdNow, when, schedule, checkpoint, sameSession,
    provider: mode === 'with_me' ? agentChoice.choice?.provider ?? '' : provider,
    model: mode === 'with_me' ? agentChoice.choice?.model ?? '' : '',
    priority, due,
    partOf: partOf ? { taskId: partOf.taskId, relation: partOf.relation } : null,
    derivedFrom: prefill.derivedFrom?.id ?? null,
    dependsOn,
  });

  const showSession = (deskIdNow: string) => { closeSearchWindow(); setTopView('desks'); activateDesk(deskIdNow); };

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
    const input = existingMode(task, draft(''), { fresh, deskName });
    const answer = await switchMode(task, input, opId);
    if (!answer.ok) { setError(answer.message); return false; }
    if (input.mode === 'autonomous') {
      const carried = answer.carriedQuestion ? ' The open question went with it.' : '';
      say(`${!input.schedule ? autonomousDone(agent, input.checkpoint ?? 'after') : autonomousLaterDone(agent, input.schedule.at ? input.schedule.at.replace('T', ' ') : 'its set times')}${carried}`, answer.opId, answer.undoUntil);
      return true;
    }
    // With you: a session opens on the desk with the brief the host answered with, or the task's own session.
    const target = deskFor(name);
    const projectOf = task.project ? projectIdOfBrain(task.project) : null;
    if (answer.sessionId) {
      const pane = addPaneToDesk(target.id, { sessionId: answer.sessionId, projectId: projectOf, paneView: 'chat' });
      showSession(target.id);
      say(`With you: its session is open in desk ${deskName}.`, answer.opId, answer.undoUntil, () => removePane(pane));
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
      ...(handing ? { agentMode: { mode: 'autonomous', agent, checkpoint, ...(schedule ? { schedule } : {}), ...(provider ? { provider } : {}) } } : {}),
      // Done when, Priority and Due go onto the task the split makes (not onto an existing one).
      ...(!onto && goal.trim() ? { goal: goal.trim() } : {}),
      ...(!onto && priority !== 'normal' ? { priority } : {}),
      ...(!onto && due ? { dueDate: due } : {}),
    }, opId);
    if (!answer.ok) { setError(answer.message); return false; }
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

  // ── choices ──
  const splitProjects = context?.projects ?? [];
  const modelEntry = entryOf(agentChoice.groups, agentChoice.choice);
  const missionLabel = kind === 'split' ? splitProjects.find((p) => p.id === projectId)?.name ?? mission?.displayName ?? null
    : projectId === NO_MISSION ? (space?.name ?? null) : mission?.displayName ?? null;
  const existingMission = existing?.project ? board?.projects.find((p) => p.id === existing.project)?.name ?? existing.project : 'none';
  const whenOptions: ReadonlyArray<[When, string]> = [
    ['now', 'Now'],
    ['tomorrow', snoozeLabel('tomorrow', times.tomorrow, zone, now)],
    ['monday', snoozeLabel('monday', times.monday, zone, now)],
    ['pick', 'Pick a date…'],
    ['weekdays', 'Every weekday…'],
    ['mondays', 'Every Monday…'],
  ];
  const whenText = when === 'now' ? 'Now' : when === 'weekdays' ? `Every weekday ${picked.time}` : when === 'mondays' ? `Every Monday ${picked.time}`
    : when === 'pick' ? `${picked.date} ${picked.time}` : snoozeLabel(when, when === 'tomorrow' ? times.tomorrow : times.monday, zone, now);
  const openTasks = (board?.tasks ?? []).filter((t) => t.spaceId === space?.id && OPEN_STATUSES.has(t.status) && t.id !== existingId);
  const tasksBy = (id: string) => board?.tasks.find((t) => t.id === id);

  const primary = kind === 'split' && onto ? 'Add to the task' : kind === 'existing' && mode === 'with_me' && takeOver && !advance ? 'Switch to with you' : actionLabel(kind, mode, when, agentWord);
  // The line under the mode switch already says it all for these.
  const summary = advanceAlone || (split && onto) || (kind === 'existing' && mode === 'with_me' && takeOver && !advance) ? null
    : summaryLine({
      mode, agent: agentWord, when, whenText, checkpoint, mission: missionLabel,
      desk: fromPane && desk ? desk.name : deskId === NEW_DESK ? null : desk?.name ?? null,
    });

  const showGoal = kind === 'existing' ? !existing?.goal?.trim() && mode === 'alone' && !advanceAlone : !(split && onto);
  const showAgent = fields.agent && !(kind === 'split' && onto);
  const showWhen = fields.when && !advanceAlone;
  const sessionChoice = kind === 'existing' && mode === 'alone' && when === 'now' && continuable && !advance;
  const showHow = showAgent || fields.desk || showWhen || sessionChoice;
  const showOptional = kind !== 'existing' && !(split && onto);
  const optionalSet = (priority !== 'normal' ? 1 : 0) + (due ? 1 : 0) + (kind === 'split' ? 0 : dependsOn.length);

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

      {/* How it runs: first, since it decides what the window asks below */}
      <div className="flex flex-col gap-2 px-5 pt-1">
        <div role="radiogroup" aria-label="How" className={cn('grid gap-0.5 rounded-xl bg-foreground/8 p-0.5', modes.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
          {modes.map(([m, label]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
              className={cn('min-h-(--target-min) rounded-lg px-2 text-ui text-muted-foreground aria-checked:bg-card aria-checked:text-foreground aria-checked:shadow-raised', FOCUS)}>
              {label}
            </button>
          ))}
        </div>
        <p className="m-0 text-ui text-muted-foreground">
          {advanceAlone ? 'It runs on the host now and advances the task stage by stage, stopping at each checkpoint.'
            : kind === 'existing' && mode === 'with_me' && takeOver ? `The task's session opens on that desk, and ${agentName(existing?.agent)} works on it with you.`
              : split && onto ? (mode === 'with_me' ? 'The brief goes to that task; its session opens, or a new one starts.' : 'The brief goes into that task; nothing starts.')
                : modeLine(mode, agentWord)}
        </p>
      </div>

      <Section title="What">
        {kind === 'existing' ? (
          <div className="flex flex-col gap-0.5">
            <div className="text-body font-semibold">{existing ? taskName(existing) : 'Loading the task…'}</div>
            {existing && <div className="text-ui text-muted-foreground">{stateName(existing)}</div>}
          </div>
        ) : (
          <Row label={kind === 'split' ? 'Title' : 'Task'} id="nt-text" required>
            <Textarea
              id="nt-text"
              autoFocus
              rows={kind === 'split' ? 2 : 3}
              value={text}
              maxLength={kind === 'split' ? TASK_NAME_MAX : undefined}
              aria-required
              placeholder={kind === 'split' ? (drafting ? 'Writing a draft…' : 'What the new topic is') : 'What should happen?'}
              onChange={(e) => setText(e.target.value)}
              className="resize-none leading-relaxed"
            />
          </Row>
        )}
        {split && !onto && (
          <Row label="Brief" id="nt-brief" required hint={(
            <span id="split-brief-status" role="status">
              {drafting && <Loader2 aria-hidden data-testid="brief-spinner" className="mr-1 inline size-3 animate-spin" />}
              {drafting ? 'Writing it from the last turns…' : draftNote ?? (split.offered ? 'Written by the agent.' : 'Drafted from the chat; change what is wrong.')}
            </span>
          )}>
            <Textarea
              id="nt-brief"
              rows={4}
              value={brief}
              aria-busy={drafting}
              aria-describedby="split-brief-status"
              placeholder="Goal, what is decided, what is open"
              onChange={(e) => setBrief(e.target.value)}
              className="resize-y"
            />
          </Row>
        )}
        {kind === 'existing' && existing?.goal?.trim() ? (
          <Row label="Done when"><Value>{existing.goal}</Value></Row>
        ) : showGoal ? (
          <Row label="Done when" id="nt-goal" required={fields.goalRequired} hint={fields.goalRequired ? 'Needed: the agent has to know when it is done.' : 'Optional.'}>
            <Input
              id="nt-goal"
              type="text"
              value={goal}
              maxLength={TASK_GOAL_MAX}
              aria-required={fields.goalRequired}
              placeholder="What has to be true at the end"
              onChange={(e) => setGoal(e.target.value)}
            />
          </Row>
        ) : null}
      </Section>

      {question && (
        <div className="mx-5 mt-3 flex flex-col gap-2 rounded-xl border border-status-you/40 bg-status-you/10 px-3 py-2.5 text-ui">
          <span><b className="text-you-ink">{agentName(existing?.agent)} asked you something that is still open:</b> {question}</span>
          <span>Answer it first, or go on anyway: the question goes into the brief and stays in the journal.</span>
          {prefill.existing?.onAnswerFirst && <span><button type="button" className={BUTTON} onClick={() => { onClose(); prefill.existing?.onAnswerFirst?.(); }}>Answer first</button></span>}
        </div>
      )}

      <Section title="Where">
        <Row label="Space" id={kind === 'new' && spaces.length > 1 ? 'nt-space' : undefined}>
          {kind === 'new' && spaces.length > 1 ? (
            <Select id="nt-space" value={space?.id ?? ''} className="w-full"
              onChange={(e) => { setSpaceId(e.target.value); setChosenAgent(''); setPartOf(prefill.partOf ?? null); setDependsOn([]); }}>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          ) : <Value>{space?.name ?? '…'}</Value>}
        </Row>
        {kind === 'new' ? (
          <Row label="Mission" id="nt-mission">
            <Select id="nt-mission" value={projectId} disabled={missions === null} className="w-full" onChange={(e) => setProjectId(e.target.value)}>
              {missions === null ? <option value={projectId}>Loading…</option> : (
                <>
                  {missions.map((p) => <option key={p.projectId} value={p.projectId}>{p.displayName}</option>)}
                  {/* A task that serves no mission belongs to the space. */}
                  <option value={NO_MISSION}>No mission</option>
                </>
              )}
            </Select>
          </Row>
        ) : kind === 'split' && !onto && splitProjects.length > 0 ? (
          <Row label="Mission" id="nt-mission">
            <Select id="nt-mission" value={projectId} className="w-full" onChange={(e) => setProjectId(e.target.value)}>
              {!splitProjects.some((p) => p.id === projectId) && <option value={projectId}>{missionLabel ?? 'This chat\'s'}</option>}
              {splitProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Row>
        ) : (
          <Row label="Mission"><Value>{kind === 'existing' ? existingMission : missionLabel ?? 'This chat\'s'}</Value></Row>
        )}
        {kind === 'new' && (partOf?.fixed ? (
          <Row label="Part of"><Value>{`${RELATION_WORD[partOf.relation]} ${partOf.name}`}</Value></Row>
        ) : (
          <Row label="Part of" id="nt-part">
            <Select id="nt-part" value={partOf?.taskId ?? ''} className="w-full"
              onChange={(e) => { const t = tasksBy(e.target.value); setPartOf(t ? { taskId: t.id, name: taskName(t), relation: partOf?.relation ?? 'sub' } : null); }}>
              <option value="">nothing (a task of its own)</option>
              {openTasks.map((t) => <option key={t.id} value={t.id}>{taskName(t)}</option>)}
            </Select>
            {partOf && (
              <Select aria-label="How it relates" value={partOf.relation} className="w-full" onChange={(e) => setPartOf({ ...partOf, relation: e.target.value as Relation })}>
                <option value="sub">as a sub-task (it closes only once this is done)</option>
                <option value="spun">spun off (linked, on its own)</option>
              </Select>
            )}
          </Row>
        ))}
        {split && !onto && context && (
          <Row label="Part of" id="nt-relation">
            <Select id="nt-relation" value={relation} className="w-full" onChange={(e) => setRelation(e.target.value as SplitRelation)}>
              {(['spun', 'sub', 'unrelated'] as SplitRelation[]).filter((r) => r !== 'sub' || context.hasTask).map((r) => (
                <option key={r} value={r}>{`${RELATION_WORD[r]} this chat's task`}</option>
              ))}
            </Select>
          </Row>
        )}
        {split && onto && <Row label="Adds to"><Value>{taskName(context?.openTasks?.find((t) => t.id === onto) ?? { title: onto })}</Value></Row>}
        {prefill.derivedFrom && <Row label="From"><Value>{prefill.derivedFrom.name}</Value></Row>}
      </Section>

      {showHow && (
        <Section title="How">
          {showAgent && (agents.length > 1 ? (
            <Row label="Agent" id="nt-agent">
              <Select id="nt-agent" value={agent} className="w-full" onChange={(e) => setChosenAgent(e.target.value)}>
                {agents.map((a) => <option key={a} value={a}>{agentName(a)}</option>)}
              </Select>
            </Row>
          ) : <Row label="Agent"><Value>{agents.length ? agentWord : 'no agent in this space'}</Value></Row>)}
          {fields.runsOn === 'model' && agentChoice.choice && (
            <Row label="Runs on" id="nt-model">
              <Select id="nt-model" value={choiceValue(agentChoice.choice)} className="w-full" onChange={(e) => { const c = parseChoice(e.target.value); if (c) agentChoice.choose(c); }}>
                {!modelEntry && <option value={choiceValue(agentChoice.choice)}>{agentChoice.choice.provider} · {agentChoice.choice.model ?? 'default'}</option>}
                {agentChoice.groups.map((g) => (
                  <optgroup key={g.provider} label={g.label}>
                    {g.entries.map((en) => <option key={en.value} value={en.value}>{`${g.label} · ${en.label}`}</option>)}
                  </optgroup>
                ))}
              </Select>
            </Row>
          )}
          {fields.runsOn === 'provider' && !advanceAlone && (
            <Row label="Runs on" id="nt-provider">
              <Select id="nt-provider" value={provider} className="w-full" onChange={(e) => setProvider(e.target.value)}>
                <option value="">Default</option>
                {TASK_PROVIDERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>
            </Row>
          )}
          {fields.desk && (fromPane && desk ? (
            <Row label="Desk"><Value>{`${desk.name} · this pane`}</Value></Row>
          ) : (
            <Row label="Desk" id="nt-desk">
              <Select id="nt-desk" value={deskId} className="w-full" onChange={(e) => setDeskId(e.target.value)}>
                {spaceDesks.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                <option value={NEW_DESK}>New desk for this task</option>
              </Select>
            </Row>
          ))}
          {showWhen && (
            <Row label="When" id="nt-when">
              <Select id="nt-when" value={when} className="w-full" onChange={(e) => setWhen(e.target.value as When)}>
                {whenOptions.map(([w, label]) => <option key={w} value={w}>{label}</option>)}
              </Select>
            </Row>
          )}
          {showWhen && (when === 'pick' || repeating(when)) && (
            <Row label={when === 'pick' ? 'Date and time' : 'Time'} hint={existing?.schedule?.crons?.length && repeating(when) ? `Times of this task are in ${existing.schedule.time_zone ?? 'UTC'}` : zone}>
              <div className="flex flex-wrap gap-2">
                {when === 'pick' && <Input type="date" aria-label="Date" value={picked.date} min={inputStamp(now, zone).date} onChange={(e) => setPicked({ ...picked, date: e.target.value })} className="w-auto" />}
                <Input type="time" aria-label="Time" value={picked.time} onChange={(e) => setPicked({ ...picked, time: e.target.value })} className="w-auto" />
              </div>
            </Row>
          )}
          {fields.eachRun && (
            <Row label="Each run" id="nt-each-run">
              <Select id="nt-each-run" value={sameSession ? 'continue' : 'fresh'} className="w-full" onChange={(e) => setSameSession(e.target.value === 'continue')}>
                <option value="fresh">starts fresh</option>
                <option value="continue">continues the last one</option>
              </Select>
            </Row>
          )}
          {fields.checkpoint && !advanceAlone && (
            <Row label="Autonomy level" id="nt-autonomy">
              <Select id="nt-autonomy" value={checkpoint} className="w-full" onChange={(e) => setCheckpoint(e.target.value as Checkpoint)}>
                {CHECKPOINTS.map(([c, label]) => <option key={c} value={c}>{label}</option>)}
              </Select>
            </Row>
          )}
          {sessionChoice && (
            <Row label="Session" id="nt-session">
              <Select id="nt-session" value={fresh ? 'fresh' : 'continue'} className="w-full" onChange={(e) => setFresh(e.target.value === 'fresh')}>
                <option value="continue">continue the last one</option>
                <option value="fresh">start fresh</option>
              </Select>
            </Row>
          )}
        </Section>
      )}

      {showOptional && (
        <div className="flex flex-col gap-3 px-5 pt-4">
          <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)}
            className={cn('inline-flex min-h-(--target-min) items-center gap-2 self-start rounded-md text-ui text-foreground', FOCUS)}>
            <span aria-hidden className="text-muted-foreground">{more ? '▾' : '▸'}</span>
            <span className="font-medium">Optional</span>
            <span className="text-muted-foreground">{kind === 'split' ? 'Priority · Due' : 'Priority · Due · Starts after'}{optionalSet ? ` (${optionalSet})` : ''}</span>
          </button>
          {more && (
            <>
              <Row label="Priority" id="nt-priority">
                <Select id="nt-priority" value={priority} className="w-full" onChange={(e) => setPriority(e.target.value as Priority)}>
                  {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                </Select>
              </Row>
              <Row label="Due" id="nt-due">
                <Input id="nt-due" type="date" value={due} min={inputStamp(now, zone).date} onChange={(e) => setDue(e.target.value)} className="w-auto" />
              </Row>
              {kind !== 'split' && (
                <Row label="Starts after" id="nt-after">
                  {dependsOn.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {dependsOn.map((id) => (
                        <button key={id} type="button" onClick={() => setDependsOn((d) => d.filter((x) => x !== id))} aria-label={`Remove ${taskName(tasksBy(id) ?? { title: id })}`} className={cn(BUTTON_SM, 'gap-1.5 text-foreground')}>
                          {taskName(tasksBy(id) ?? { title: id })} <span aria-hidden className="text-muted-foreground">×</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <Select id="nt-after" value="" className="w-full" onChange={(e) => { const id = e.target.value; if (id) setDependsOn((d) => [...d, id]); }}>
                    <option value="">{dependsOn.length ? 'and…' : 'no other task'}</option>
                    {openTasks.filter((t) => !dependsOn.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{taskName(t)}</option>)}
                  </Select>
                </Row>
              )}
            </>
          )}
        </div>
      )}

      {(error || (lacking && !sending && lacking.startsWith('An agent'))) && (
        <p role={error ? 'alert' : undefined} className={cn('m-0 px-5 pt-3 text-ui', error ? 'text-stopped-ink' : 'text-muted-foreground')}>{error ?? lacking}</p>
      )}

      <footer className="mt-5 flex flex-col gap-3 border-t border-border px-5 py-3">
        {summary && <p className="m-0 text-ui text-foreground">{summary}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {kind === 'new' && mode === 'only'
            ? <label className="flex items-center gap-1.5 text-ui text-muted-foreground"><input type="checkbox" checked={another} onChange={(e) => setAnother(e.target.checked)} /> Create another</label>
            : <span className="text-caption text-muted-foreground">⌘↵ to send</span>}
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
        </div>
      </footer>
    </div>
  );
}
