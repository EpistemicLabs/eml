import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { useQueries } from "@tanstack/react-query";
import { engramQuery, useAddTaskEntry } from "@/lib/queries";
import { useWritable } from "@/stores/useTeamStore";
import { BrainCard } from "@/components/brain/ui";
import { TASK_STAGES, TASK_STAGE_HINTS, taskStage, type Engram, type Relation, type TaskEntry, type TaskStage } from "@/lib/types";
import { cn } from "@/lib/utils";
import { FIELD, FOCUS, LABEL, PRIMARY, Select } from "@/shared/view/ui";
import { ReviewFlag, TypeBadge } from "@/shared/view/ui/EngramType";
import { clock, dayNumber, formatInZone, userTimeZone } from "@/lib/time-zone";
import { ageOf, parseTime } from '@/lib/time';
import { when } from '@/lib/task-board';

// v0.15 (spec §2–§4, cockpit Cluster K): the task as a hub inside the engram
// drawer — stage + status, outcome on close, parent / sub-tasks, the decisions
// and notes linked to it, and its journal. Relations shown here are taken out
// of the generic Relations card (the caller renders the rest). Tokens v2: stage,
// status and outcome are grey with a label; strength (text colour vs grey) says
// what is current.

const OPEN = new Set(["planned", "active"]);

function label(e: Engram): string {
  if (e.title) return e.title;
  const line = e.content.split("\n").find((l) => l.trim());
  return (line ?? e.content).slice(0, 80);
}

function CardTitle({ children }: { children: React.ReactNode }) {
  return <div className={cn(LABEL, "mb-2")}>{children}</div>;
}

export function StageChip({ stage, move = false }: { stage: TaskStage; move?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 text-caption text-foreground">
      {move ? `→ ${stage}` : stage}
    </span>
  );
}

/** Stage stepper (the status is in the drawer's header). Grey once the task is closed (the stage is frozen). */
export function TaskStageCard({ engram }: { engram: Engram }) {
  const stage = taskStage(engram);
  const closed = !OPEN.has(engram.status);
  if (!stage) {
    return (
      <BrainCard className="px-4 py-2.5">
        <span className="text-ui text-muted-foreground">No stage — a plain task</span>
      </BrainCard>
    );
  }
  const at = TASK_STAGES.indexOf(stage);
  return (
    <BrainCard className="px-4 py-3">
      <CardTitle>{closed ? "Stage · frozen" : "Stage"}</CardTitle>
      <div className="flex flex-wrap gap-1" aria-label={`Stage: ${stage}`}>
        {TASK_STAGES.map((s, i) => (
          <div key={s} className="flex min-w-16 flex-1 flex-col gap-1">
            <div
              className={cn(
                "h-1 rounded-full",
                i > at ? "bg-muted" : closed ? (i === at ? "bg-border-strong" : "bg-border") : i === at ? "bg-foreground" : "bg-foreground/40",
              )}
            />
            <span title={TASK_STAGE_HINTS[s]} className={`text-caption ${i === at ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{s}</span>
          </div>
        ))}
      </div>
    </BrainCard>
  );
}

/** The closing result — shown once a task is resolved or invalidated. */
export function TaskOutcome({ engram }: { engram: Engram }) {
  const outcome = engram.properties?.outcome;
  if (typeof outcome !== "string" || !outcome.trim()) return null;
  const resolved = engram.status === "resolved";
  return (
    <div className={cn("flex items-baseline gap-3 rounded-lg border bg-muted px-3.5 py-2.5", resolved ? "border-border-strong" : "border-border")}>
      <span className={cn(LABEL, resolved && "text-foreground")}>Outcome</span>
      <span className="text-ui text-foreground">{outcome}</span>
    </div>
  );
}

function HubRow({ e, relation, href, side }: { e: Engram; relation?: string; href: string; side?: React.ReactNode }) {
  const stage = taskStage(e);
  return (
    <Link to={href} className={cn("flex min-h-(--target-min) items-center gap-2 rounded-md px-2 py-1.5 transition-colors duration-(--duration-fast) hover:bg-(--color-v2-hover)", FOCUS)}>
      {relation && (
        <>
          <span className="w-3 shrink-0 text-center text-muted-foreground">←</span>
          <span className="shrink-0 text-caption text-muted-foreground">{relation}</span>
        </>
      )}
      <span className="shrink-0">
        <TypeBadge type={e.type} />
      </span>
      <span className="min-w-0 flex-1 truncate text-ui">{label(e)}</span>
      {stage && OPEN.has(e.status) && <StageChip stage={stage} />}
      {side}
    </Link>
  );
}

function MiniStatus({ status }: { status: string }) {
  return (
    <span className={cn("shrink-0 rounded-full border px-1.5 text-caption", status === "active" ? "border-border-strong text-foreground" : "border-border text-muted-foreground")}>
      {status}
    </span>
  );
}

/** A step's place in its plan: whose turn it is, what it still waits for, its checkpoint, its status. */
function StepSide({ step, steps }: { step: Engram; steps: Engram[] }) {
  const props = step.properties ?? {};
  const waiting = props.waiting_on as { who?: string } | undefined;
  const dependsOn = Array.isArray(props.depends_on) ? (props.depends_on as string[]) : [];
  const blockedBy = dependsOn
    .map((id) => steps.find((s) => s.id === id))
    .filter((s): s is Engram => !!s && s.status !== "resolved");
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {waiting?.who && <span className="text-caption font-medium text-foreground">{waiting.who}'s turn</span>}
      {OPEN.has(step.status) && blockedBy.length > 0 && (
        <span className="max-w-40 truncate text-caption text-muted-foreground" title={blockedBy.map(label).join(", ")}>
          after {blockedBy.map(label).join(", ")}
        </span>
      )}
      {typeof props.checkpoint === "string" && props.checkpoint !== "none" && (
        <span className="text-caption text-muted-foreground">{props.checkpoint === "before" ? "go first" : "review after"}</span>
      )}
      <MiniStatus status={step.status} />
    </span>
  );
}

/** Whose turn it is on this task (the cockpit's router writes it): only shown while someone has to act. */
export function WaitingOnCard({ engram }: { engram: Engram }) {
  const waiting = engram.properties?.waiting_on as { who?: string; why?: string; since?: string } | undefined;
  if (!waiting?.who || !OPEN.has(engram.status)) return null;
  return (
    <BrainCard className="px-4 py-3">
      <CardTitle>Waiting on {waiting.who}</CardTitle>
      <div className="text-ui text-foreground">{waiting.why}</div>
      {waiting.since && <div className="mt-1 text-caption text-muted-foreground">since {waiting.since.slice(0, 16).replace("T", " ")}</div>}
    </BrainCard>
  );
}

/**
 * Hub blocks for a task + the relations left for the generic card. Loads the
 * linked engrams in one batch (react-query cached — opening one is instant).
 */
export function useTaskHub(engram: Engram) {
  // Non-task engrams have no hub — no extra loads (the hook still runs, unconditionally).
  const rels = engram.type === "task" ? (engram.relations ?? []) : [];
  const parentRel = rels.find((r) => r.relation === "part_of" && r.source_id === engram.id);
  const childRels = rels.filter((r) => r.relation === "part_of" && r.target_id === engram.id);
  const linkRels = rels.filter(
    (r) => r.target_id === engram.id && (r.relation === "derived_from" || r.relation === "refines"),
  );
  const ids = [...childRels.map((r) => r.source_id), ...linkRels.map((r) => r.source_id)];
  const results = useQueries({ queries: ids.map((id) => engramQuery(id)) });
  const byId = new Map<string, Engram>();
  results.forEach((q) => q.data && byId.set(q.data.id, q.data));

  const children = childRels.map((r) => byId.get(r.source_id)).filter((e): e is Engram => !!e);
  const decisions: Array<{ r: Relation; e: Engram }> = [];
  const notes: Array<{ r: Relation; e: Engram }> = [];
  for (const r of linkRels) {
    const e = byId.get(r.source_id);
    if (!e) continue;
    if (r.relation === "derived_from" && e.type === "decision") decisions.push({ r, e });
    else if (r.relation === "refines" && e.type !== "task") notes.push({ r, e });
  }
  const shown = new Set<string>([
    ...(parentRel ? [parentRel.id] : []),
    ...childRels.map((r) => r.id),
    ...decisions.map((x) => x.r.id),
    ...notes.map((x) => x.r.id),
  ]);
  return {
    parentId: parentRel?.target_id ?? null,
    children,
    decisions,
    notes,
    rest: (engram.relations ?? []).filter((r) => !shown.has(r.id)),
  };
}

export function TaskHubBlocks({
  hub,
  relationHref,
  ParentRef,
}: {
  hub: ReturnType<typeof useTaskHub>;
  relationHref: (otherId: string) => string;
  ParentRef: (props: { id: string }) => React.ReactNode;
}) {
  const open = hub.children.filter((c) => OPEN.has(c.status)).length;
  // A plan (task system): steps with a checkpoint. Its rows say how far each one is and what it waits for.
  const plan = hub.children.some((c) => typeof c.properties?.checkpoint === "string");
  const done = hub.children.filter((c) => c.status === "resolved").length;
  return (
    <>
      {(hub.parentId || hub.children.length > 0) && (
        <BrainCard className="px-3 py-3">
          {hub.parentId && (
            <div className="mb-2 flex items-center gap-2 px-1 text-ui text-muted-foreground">
              <span>Part of</span>
              <ParentRef id={hub.parentId} />
            </div>
          )}
          {hub.children.length > 0 && (
            <>
              <div className="px-1">
                <CardTitle>
                  {plan ? (
                    <>Plan <span className="font-normal tracking-normal normal-case">· {done} of {hub.children.length} done</span></>
                  ) : (
                    <>Sub-tasks <span className="font-normal tracking-normal normal-case">· {open} of {hub.children.length} open</span></>
                  )}
                </CardTitle>
              </div>
              <div className="flex flex-col gap-0.5">
                {hub.children.map((c) => (
                  <HubRow key={c.id} e={c} href={relationHref(c.id)} side={plan ? <StepSide step={c} steps={hub.children} /> : <MiniStatus status={c.status} />} />
                ))}
              </div>
            </>
          )}
        </BrainCard>
      )}
      {(hub.decisions.length > 0 || hub.notes.length > 0) && (
        <BrainCard className="px-3 py-3">
          {hub.decisions.length > 0 && (
            <>
              <div className="px-1">
                <CardTitle>Decisions <span className="font-normal tracking-normal normal-case">· {hub.decisions.length}</span></CardTitle>
              </div>
              <div className="flex flex-col gap-0.5">
                {hub.decisions.map(({ r, e }) => (
                  <HubRow key={r.id} e={e} relation={r.relation} href={relationHref(e.id)} />
                ))}
              </div>
            </>
          )}
          {hub.notes.length > 0 && (
            <div className={hub.decisions.length > 0 ? "mt-3" : undefined}>
              <div className="px-1">
                <CardTitle>Plan &amp; notes <span className="font-normal tracking-normal normal-case">· {hub.notes.length}</span></CardTitle>
              </div>
              <div className="flex flex-col gap-0.5">
                {hub.notes.map(({ r, e }) => (
                  <HubRow key={r.id} e={e} relation={r.relation} href={relationHref(e.id)} />
                ))}
              </div>
            </div>
          )}
        </BrainCard>
      )}
    </>
  );
}

// "decision taken: <label> (<uuid>)" / "note written: …" — entries core writes
// for a task-linked write (Cluster C). Shown as "auto" with the id as a link.
// v0.19: the server writes change entries (kind "change"); many end with the
// id of the engram they concern — "decision taken: <label> (<id>)" — which is
// linked. Only used for the link, not to tell change from note.
const TRAILING_ID = /^(.*) \(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)$/s;

/** A journal entry's time as a point in time (decision ui-time-formats): "09:00" today, else "4 Dec 09:00". */
export function formatAt(iso: string, now = Date.now()): string {
  return Number.isNaN(Date.parse(iso)) ? iso : when(iso, now);
}

/** A folded journal's time: the same point in time. */
export const shortAt = formatAt;

/**
 * The one line a folded journal shows: the newest note (the server's change entries only restate a field),
 * a leading Markdown heading as its label ("### Handoff" → "Handoff"), the rest on one line. A handoff is
 * already the panel's "Now" line, so the newest note that is not one wins; a journal of handoffs only shows its newest.
 */
export function journalGist(entries: Array<Pick<TaskEntry, "kind" | "text" | "note_kind">>): { head: string | null; text: string } | null {
  const notes = entries.filter((e) => e.kind === "note" && e.text.trim());
  // v0.29: a handoff is an entry of kind handoff; one from before has its heading in its words
  const isHandoff = (e: Pick<TaskEntry, "text" | "note_kind">) => e.note_kind === "handoff" || /^#{1,6}\s+handoff\b/i.test(e.text.trim());
  const note = notes.find((e) => !isHandoff(e)) ?? notes[0];
  if (!note) return null;
  const lines = note.text.split("\n").map((l) => l.trim()).filter(Boolean);
  const heading = /^#{1,6}\s+(.+)$/.exec(lines[0] ?? "");
  const rest = (heading ? lines.slice(1) : lines).join(" · ").replace(/^Result:\s*/, "");
  return { head: heading ? heading[1] : note.note_kind === "handoff" ? "Handoff" : null, text: rest };
}

/**
 * The task's append-only journal, newest first, under a one-line composer. `foldable`: it starts folded to
 * one line (count, newest time, the newest note's gist) and opens on a click; folded again for each task.
 * `bare`: the entries alone, without card, heading or composer (the task column's Journal fold shows entries only).
 */
export function TaskJournal({ engram, relationHref, foldable = false, bare = false }: { engram: Engram; relationHref: (otherId: string) => string; foldable?: boolean; bare?: boolean }) {
  // newest first: where the task stands is the latest entry
  const entries: TaskEntry[] = (engram.entries ?? []).filter((e) => e.kind === "note" || e.kind === "change").reverse();
  const [open, setOpen] = useState(!foldable);
  const gist = journalGist(entries);
  const add = useAddTaskEntry();
  const brain = useWritable();
  const [text, setText] = useState("");
  const [stage, setStage] = useState<TaskStage | "">("");
  const closed = !OPEN.has(engram.status);

  function submit(ev: React.FormEvent) {
    ev.preventDefault();
    const t = text.trim();
    if (!t) return;
    add.mutate(
      { taskId: engram.id, text: t, stage: stage || undefined },
      { onSuccess: () => { setText(""); setStage(""); } },
    );
  }

  const list = entries.length === 0 ? (
        <p className="text-caption text-muted-foreground">No entries yet.</p>
      ) : (
        <ol className="flex flex-col">
          {entries.map((e, i) => {
            // A stage change is only visible against the entry before it in time
            // (the next one down) — the oldest entry just carries the stage the task had then.
            const moved = i < entries.length - 1 && e.stage !== null && e.stage !== entries[i + 1].stage;
            const change = e.kind === "change";
            const linked = change ? TRAILING_ID.exec(e.text) : null;
            return (
              <li key={e.id} className="grid grid-cols-(--grid-journal) gap-2.5">
                <div className="flex flex-col items-center">
                  {/* A note is a solid dot; a change the server wrote is a hollow one. */}
                  <span
                    aria-hidden
                    className={cn("mt-1.5 size-(--size-journal-dot) shrink-0 rounded-full", change ? "border border-border-strong" : "bg-foreground")}
                  />
                  {i < entries.length - 1 && <span className="mt-1 w-px flex-1 bg-border" />}
                </div>
                <div className="pb-3">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-caption text-muted-foreground">
                    <span>{formatAt(e.at)}</span>
                    {e.author && <span>{e.author}</span>}
                    {moved && <StageChip stage={e.stage!} move />}
                    {change && <span className="rounded-full border border-dashed border-border px-1.5 text-caption">change</span>}
                    {/* v0.29: what a note is and, for an agent's claim, how it knew */}
                    {e.note_kind === "handoff" && <span className="rounded-full border border-border px-1.5 text-caption">Handoff</span>}
                    {e.writer === "agent" && e.how && <span className="rounded-full border border-dashed border-border px-1.5 text-caption">{e.how}</span>}
                  </div>
                  <div className={change ? "mt-0.5 text-caption whitespace-pre-wrap text-muted-foreground" : "mt-0.5 text-ui whitespace-pre-wrap text-foreground"}>
                    {linked ? (
                      <>
                        {linked[1]}{" "}
                        <Link to={relationHref(linked[2])} className={cn("rounded-sm underline decoration-dotted underline-offset-2 hover:text-foreground", FOCUS)}>
                          open
                        </Link>
                      </>
                    ) : (
                      e.text
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      );
  if (bare) return <div id={`journal-${engram.id}`}>{list}</div>;

  return (
    <BrainCard className={foldable ? "px-1.5 py-1.5" : "px-4 py-3"}>
      {foldable ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`journal-${engram.id}`}
          onClick={() => setOpen((o) => !o)}
          className={cn("grid min-h-(--target-comfortable) w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-1.5 py-1 text-left hover:bg-(--color-v2-hover)", FOCUS)}
        >
          <ChevronRight aria-hidden className={cn("size-3.5 text-muted-foreground transition-transform duration-(--duration-fast)", open && "rotate-90")} />
          <span className="flex min-w-0 flex-col">
            <span className={LABEL}>
              Journal{" "}
              <span className="font-normal tracking-normal normal-case">
                · {entries.length} {entries.length === 1 ? "entry" : "entries"}{open ? ", newest first" : ""}
              </span>
            </span>
            {!open && gist && (
              <span className="line-clamp-2 text-ui text-muted-foreground">
                {gist.head && <b className="font-medium text-foreground">{gist.head}: </b>}{gist.text}
              </span>
            )}
          </span>
          {entries[0] && <time dateTime={entries[0].at} title={formatAt(entries[0].at)} className="whitespace-nowrap text-caption tabular-nums text-muted-foreground">newest {shortAt(entries[0].at)}</time>}
        </button>
      ) : (
        <CardTitle>
          Journal{" "}
          <span className="font-normal tracking-normal normal-case">
            · {entries.length} {entries.length === 1 ? "entry" : "entries"}, newest first
          </span>
        </CardTitle>
      )}
      {open && (
      <div id={`journal-${engram.id}`} className={foldable ? "px-2.5 pt-2 pb-1.5" : undefined}>
      <form onSubmit={submit} className="mb-3 flex flex-wrap gap-2">
        <input
          aria-label="New journal entry"
          value={text}
          onChange={(ev) => setText(ev.target.value)}
          placeholder="Add an entry — what happened, what's next"
          className={cn(FIELD, "w-auto min-w-0 flex-1 text-ui")}
        />
        {!closed && (
          <Select
            aria-label="Stage change"
            value={stage}
            onChange={(ev) => setStage(ev.target.value as TaskStage | "")}
            className="text-ui"
          >
            <option value="">stage —</option>
            {TASK_STAGES.map((s) => <option key={s} value={s} title={TASK_STAGE_HINTS[s]}>{s}</option>)}
          </Select>
        )}
        <button
          type="submit"
          disabled={!text.trim() || add.isPending || !brain.writable}
          title={brain.reason ?? undefined}
          className={cn(PRIMARY, "px-3 text-ui")}
        >
          {add.isPending ? "Adding…" : "Add"}
        </button>
      </form>
      {add.error && <p className="-mt-1 mb-3 text-caption text-stopped-ink">{(add.error as Error).message}</p>}
      {list}
      </div>
      )}
    </BrainCard>
  );
}

// v0.15: open-task lists filter by stage ("all" includes tasks without one).
export type StageFilter = "all" | TaskStage;
export const STAGE_FILTER_OPTIONS: ReadonlyArray<{ value: StageFilter; label: string }> = [
  { value: "all", label: "all" },
  ...TASK_STAGES.map((s) => ({ value: s, label: s })),
];
export function filterByStage(tasks: Engram[], f: StageFilter): Engram[] {
  return f === "all" ? tasks : tasks.filter((t) => taskStage(t) === f);
}

// Brain timestamps come as ISO ('…T…Z') or SQLite UTC ('YYYY-MM-DD HH:MM:SS').
export const parseBrainTime = parseTime;

/** The age in the UI's one form (lib/time ageOf); the date as written when it cannot be read. */
export function timeAgo(t: string, now = Date.now()): string {
  return Number.isFinite(parseBrainTime(t)) ? ageOf(t, now) : t.slice(0, 10);
}

/** Open tasks, most recently updated first (no priority sort until priority-significance-rework). */
export function byLastUpdate(tasks: Engram[]): Engram[] {
  return [...tasks].sort((a, b) => parseBrainTime(b.updated_at) - parseBrainTime(a.updated_at));
}

/**
 * v0.15: the task row for the wide open-tasks panels — kept lean: name, stage,
 * status (in progress / open), assignee, last update; the project on the
 * dashboard. Everything else lives in the engram drawer.
 */
export function TaskRow({
  task,
  href,
  onOpen,
  showScope = false,
}: {
  task: Engram;
  href: string;
  onOpen?: () => void;
  showScope?: boolean;
}) {
  const stage = taskStage(task);
  const ids = task.properties?.assignee_ids;
  const assignee = Array.isArray(ids) && ids.length > 0 ? ids.join(", ") : null;
  const inProgress = task.status === "active";
  return (
    <Link
      to={href}
      onClick={onOpen}
      title={task.content}
      className={cn("flex items-center gap-4 rounded-lg bg-background px-3 py-2 transition-colors duration-(--duration-fast) hover:bg-(--color-v2-hover)", FOCUS)}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-body">
          <span className="truncate">{label(task)}</span>
          {stage && <StageChip stage={stage} />}
          {task.review_due && <ReviewFlag />}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui text-muted-foreground">
          {showScope && <span className="truncate">{task.scope.replace(/^mission\./, "")}</span>}
          {showScope && <span aria-hidden>·</span>}
          <span className="inline-flex shrink-0 items-center gap-1.5">
            <span aria-hidden className={cn("inline-block size-1.5 rounded-full", inProgress ? "bg-foreground" : "border border-muted-foreground")} />
            {inProgress ? "in progress" : "open"}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 text-ui text-muted-foreground tabular-nums">
        {assignee && <span title="assignee">→ {assignee}</span>}
        <span title={`last update ${task.updated_at}`}>{timeAgo(task.updated_at)}</span>
      </div>
    </Link>
  );
}
