import { useState } from "react";
import { Link } from "react-router";
import { useEngram, useSubjectMembers, useSubjects } from "@/lib/queries";
import { ReviewActions } from "@/components/review-actions";
import { BrainCard } from "@/components/brain/ui";
import { TYPE_FIELD_ORDER, type Engram, type Entry, type LearningState, type Relation, type Subject } from "@/lib/types";
import { WaitingOnCard } from "@/components/task-sections";
import { TaskHubBlocks, TaskJournal, TaskOutcome, TaskStageCard, useTaskHub } from "@/components/task-sections";
import { TaskRunCard } from "@/components/task-run";
import type { Project } from "@/types/app";
import { cn } from "@/lib/utils";
import { FOCUS, LABEL } from "@/shared/view/ui";
import { ReviewFlag, TypeBadge } from "@/shared/view/ui/EngramType";
import { inputStamp } from "@/lib/time-zone";

// Ported from packages/web/components/engram-detail.tsx (next/link → react-router
// Link; web's Card → the cockpit's BrainCard). The engram body inside the
// drawer: header with type + title + review flag, meta line, the review
// triage bar while flagged, subjects (v0.14) + tags, content, properties (UUIDs
// resolve to engram links) and relations (the other side resolved to type + title).

// Human label for a related engram — title if it has one, else the first
// non-empty content line, trimmed.
function engramLabel(e: Engram): string {
  if (e.title) return e.title;
  const line = e.content.split("\n").find((l) => l.trim());
  return (line ?? e.content).slice(0, 80);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

// A clickable reference to another engram by id — resolves its type + title
// so a raw UUID (in a relation or a property like `supersedes`) reads as a
// human label. Fetch is react-query-cached; falls back to a short id if the
// target can't be loaded (e.g. deleted).
function EngramRef({ id, relationHref }: { id: string; relationHref: (otherId: string) => string }) {
  const { data } = useEngram(id);
  return (
    <Link to={relationHref(id)} className={cn("inline-flex min-h-(--target-min) min-w-0 items-center gap-1.5 rounded-md px-1.5 transition-colors duration-(--duration-fast) hover:bg-(--color-v2-hover)", FOCUS)}>
      {data && (
        <span className="shrink-0">
          <TypeBadge type={data.type} />
        </span>
      )}
      <span className="min-w-0 truncate">{data ? engramLabel(data) : `${id.slice(0, 8)}…`}</span>
    </Link>
  );
}

// Renders one property value. UUIDs (single or a homogeneous array of them) are
// engram references → resolve to title links; everything else stays raw text.
function PropertyValue({ value, relationHref }: { value: unknown; relationHref: (otherId: string) => string }) {
  if (isUuid(value)) return <EngramRef id={value} relationHref={relationHref} />;
  if (Array.isArray(value) && value.length > 0 && value.every(isUuid)) {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        {value.map((id) => (
          <EngramRef key={id} id={id} relationHref={relationHref} />
        ))}
      </div>
    );
  }
  return <span className="break-all">{typeof value === "string" ? value : JSON.stringify(value)}</span>;
}

// A relation row resolves the *other* engram (relations carry only UUIDs) so it
// can show that engram's type + title instead of a raw id. The fetch is
// react-query-cached, so clicking through opens the target drawer instantly.
function RelationItem({
  relation,
  engramId,
  relationHref,
}: {
  relation: Relation;
  engramId: string;
  relationHref: (otherId: string) => string;
}) {
  const outgoing = relation.source_id === engramId;
  const other = outgoing ? relation.target_id : relation.source_id;
  const { data } = useEngram(other);

  return (
    <Link to={relationHref(other)} className={cn("flex min-h-(--target-min) items-center gap-2 rounded-md px-2 py-1.5 transition-colors duration-(--duration-fast) hover:bg-(--color-v2-hover)", FOCUS)}>
      <span className="w-3 shrink-0 text-center text-muted-foreground">{outgoing ? "→" : "←"}</span>
      <span className="shrink-0 text-caption text-muted-foreground">{relation.relation}</span>
      {data && (
        <span className="shrink-0">
          <TypeBadge type={data.type} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-ui">{data ? engramLabel(data) : "…"}</span>
    </Link>
  );
}

// A subject chip carries its lifecycle — active = a strong edge and a solid dot,
// closed = grey, hollow dot, struck through (no hue). Rounded-rect (not a pill) with a status dot so
// it never reads as a tag pill or the green review flag. Click = show the other
// engrams in this subject (across scopes).
function SubjectChip({ id, subject, open, onClick }: { id: string; subject?: Subject; open: boolean; onClick: () => void }) {
  const status = subject?.status ?? "active";
  const closed = status === "closed";
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${subject?.description ?? subject?.name ?? id} · ${status} · click for the other engrams in this subject`}
      aria-expanded={open}
      className={cn(
        "inline-flex min-h-(--target-min) items-center gap-1.5 rounded-md border px-2 text-caption transition-colors duration-(--duration-fast)",
        closed ? "border-border text-muted-foreground" : "border-border-strong text-foreground",
        open ? "bg-(--color-v2-selected)" : "bg-card hover:bg-(--color-v2-hover)",
        FOCUS,
      )}
    >
      <span aria-hidden className={cn("inline-block size-1.5 rounded-full", closed ? "border border-border-strong" : "bg-foreground")} />
      <span className={closed ? "line-through" : undefined}>{subject?.name ?? id}</span>
      <span className="uppercase tracking-label text-muted-foreground">{status}</span>
    </button>
  );
}

// The other engrams in one subject, across scopes — the subject lens's strand as a list.
function SubjectMembers({ subject, id, engramId, relationHref }: {
  subject?: Subject;
  id: string;
  engramId: string;
  relationHref: (otherId: string) => string;
}) {
  const { data, isLoading } = useSubjectMembers(id);
  const others = (data?.engrams ?? []).filter((e) => e.id !== engramId);
  return (
    <BrainCard className="px-3 py-3">
      <div className="px-1">
        <CardTitle>
          {subject?.name ?? id} · {others.length} other engram{others.length === 1 ? "" : "s"}
        </CardTitle>
        {subject?.description && <p className="-mt-1 mb-2 text-caption text-muted-foreground">{subject.description}</p>}
      </div>
      {isLoading ? (
        <p className="px-1 text-caption text-muted-foreground">Loading…</p>
      ) : others.length === 0 ? (
        <p className="px-1 text-caption text-muted-foreground">No other engrams in this subject yet.</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {others.map((e) => (
            <Link key={e.id} to={relationHref(e.id)} className={cn("flex min-h-(--target-min) items-center gap-2 rounded-md px-2 py-1.5 transition-colors duration-(--duration-fast) hover:bg-(--color-v2-hover)", FOCUS)}>
              <span className="shrink-0">
                <TypeBadge type={e.type} />
              </span>
              <span className="min-w-0 flex-1 truncate text-ui">{engramLabel(e)}</span>
              <span className="shrink-0 text-caption text-muted-foreground">{e.scope}</span>
            </Link>
          ))}
        </div>
      )}
    </BrainCard>
  );
}

function CardTitle({ children }: { children: React.ReactNode }) {
  return <div className={cn(LABEL, "mb-2")}>{children}</div>;
}

// Shared engram body for the drawer (web also rendered it on a full page;
// the cockpit has no page routes — the drawer is the detail surface). How
// relation links resolve is the caller's: the drawer swaps `?engram=`.
export function EngramDetail({
  id,
  relationHref,
  projects,
  onLeave,
  runInBackground = false,
}: {
  id: string;
  relationHref: (otherId: string) => string;
  /** The cockpit's projects — a task offers a task run with them (v0.17). */
  projects?: Project[];
  /** Called when an action moves the user away from the drawer (a task run opens). */
  onLeave?: () => void;
  /** A task run starts without a desk by default (the Tasks view). */
  runInBackground?: boolean;
}) {
  const { data: engram, isLoading, error } = useEngram(id);
  const subjectsQuery = useSubjects();
  const [openSubject, setOpenSubject] = useState<string | null>(null);

  if (isLoading) return <p className="text-ui text-muted-foreground">Loading…</p>;
  if (error) return <p className="text-ui text-stopped-ink">{(error as Error).message}</p>;
  if (!engram) return <p className="text-ui text-muted-foreground">Not found.</p>;

  const isTask = engram.type === "task";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <TypeBadge type={engram.type} />
        <h1 className="text-heading font-semibold tracking-tight text-foreground">{engram.title ?? engram.type}</h1>
        {engram.review_due && <ReviewFlag />}
        {engram.learning && <LearningBadge state={engram.learning} />}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
        <span>{engram.scope}</span>
        <span>status: {engram.status}</span>
        {engram.ingested_by && <span>by {engram.ingested_by}</span>}
        <span>updated {engram.updated_at.slice(0, 10)}</span>
      </div>

      {engram.review_due && <ReviewActions engram={engram} />}

      {engram.subjects && engram.subjects.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn(LABEL, "mr-0.5")}>Subjects</span>
          {engram.subjects.map((t) => (
            <SubjectChip
              key={t}
              id={t}
              subject={subjectsQuery.data?.subjects.find((x) => x.id === t)}
              open={openSubject === t}
              onClick={() => setOpenSubject((cur) => (cur === t ? null : t))}
            />
          ))}
        </div>
      )}

      {openSubject && engram.subjects?.includes(openSubject) && (
        <SubjectMembers
          id={openSubject}
          subject={subjectsQuery.data?.subjects.find((x) => x.id === openSubject)}
          engramId={engram.id}
          relationHref={relationHref}
        />
      )}

      {engram.tags && engram.tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn(LABEL, "mr-0.5")}>Tags</span>
          {engram.tags.map((t) => (
            <span key={t} className="rounded-full bg-muted px-2 text-caption text-muted-foreground">
              {t}
            </span>
          ))}
        </div>
      )}

      {isTask && <WaitingOnCard engram={engram} />}
      {isTask && <TaskOutcome engram={engram} />}
      {isTask && <TaskStageCard engram={engram} />}
      {isTask && projects && <TaskRunCard engram={engram} projects={projects} onStarted={onLeave} background={runInBackground} />}

      <BrainCard className="px-4 py-3">
        <div className="text-body leading-relaxed whitespace-pre-wrap text-foreground">{engram.content}</div>
      </BrainCard>

      <EngramTail engram={engram} relationHref={relationHref} />
      <Provenance engram={engram} />
    </div>
  );
}

// Everything below the content: for a task the hub (parent / sub-tasks, linked
// decisions + notes) and the journal first (v0.15); then properties and the
// relations not already shown in the hub. Own component so the hub hook always runs.
function EngramTail({ engram, relationHref }: { engram: Engram; relationHref: (otherId: string) => string }) {
  const isTask = engram.type === "task";
  const hub = useTaskHub(engram);
  const relations = isTask ? hub.rest : (engram.relations ?? []);
  // v0.19: the type's named fields in their order, then anything else (legacy)
  // under "other". stage + outcome have their own cards on a task; app is the
  // software's own state (the notes pane's hash), not shown.
  const props = engram.properties ?? {};
  const named = (TYPE_FIELD_ORDER[engram.type] ?? []).filter(
    (k) => props[k] !== undefined && props[k] !== null && !(isTask && (k === "stage" || k === "outcome" || k === "waiting_on" || k === "waits")),
  );
  const other = Object.keys(props).filter((k) => !(TYPE_FIELD_ORDER[engram.type] ?? []).includes(k) && k !== "app");
  const otherEntries = (engram.entries ?? []).filter((e) => e.kind === "evidence" || e.kind === "review" || (!isTask && (e.kind === "note" || e.kind === "change")));

  return (
    <>
      {isTask && (
        <TaskHubBlocks hub={hub} relationHref={relationHref} ParentRef={({ id }) => <EngramRef id={id} relationHref={relationHref} />} />
      )}
      {isTask && engram.bound && engram.bound.length > 0 && (
        <BrainCard className="px-3 py-3">
          <div className="px-1">
            <CardTitle>Bound — closes with the task unless kept ({engram.bound.length})</CardTitle>
          </div>
          <div className="flex flex-col gap-0.5">
            {engram.bound.map((b) => (
              <EngramRef key={b.id} id={b.id} relationHref={relationHref} />
            ))}
          </div>
        </BrainCard>
      )}
      {isTask && <TaskJournal engram={engram} relationHref={relationHref} />}

      {named.length > 0 && <FieldsCard title="Fields" keys={named} props={props} relationHref={relationHref} />}
      {otherEntries.length > 0 && <EntriesCard engram={engram} entries={otherEntries} />}
      {other.length > 0 && <FieldsCard title="Other" keys={other} props={props} relationHref={relationHref} />}

      {relations.length > 0 && (
        <BrainCard className="px-3 py-3">
          <div className="px-1">
            <CardTitle>Relations ({relations.length})</CardTitle>
          </div>
          <div className="flex flex-col gap-0.5">
            {relations.map((r) => (
              <RelationItem key={r.id} relation={r} engramId={engram.id} relationHref={relationHref} />
            ))}
          </div>
        </BrainCard>
      )}
    </>
  );
}

// v0.19: one row per field, in the given order.
const FIELD_LABELS: Record<string, string> = {
  next_step: "next step", assignee_ids: "assignees", due_date: "due", review_due_at: "review due",
  occurred_at: "occurred", change_type: "change", source_url: "source url",
  source_name: "source name", checked_at: "checked", rule_type: "rule type", open_threads: "open threads",
  depends_on: "depends on",
};

function FieldsCard({ title, keys, props, relationHref }: {
  title: string;
  keys: string[];
  props: Record<string, unknown>;
  relationHref: (otherId: string) => string;
}) {
  return (
    <BrainCard className="px-4 py-3">
      <CardTitle>{title}</CardTitle>
      <div className="flex flex-col gap-1 text-ui">
        {keys.map((k) => (
          <div key={k} className="flex gap-2">
            <span className="min-w-36 shrink-0 text-muted-foreground">{FIELD_LABELS[k] ?? k}</span>
            <div className="min-w-0 flex-1 whitespace-pre-wrap text-foreground">
              {Array.isArray(props[k]) && !(props[k] as unknown[]).every(isUuid)
                ? <ul className="list-disc pl-4">{(props[k] as unknown[]).map((v, i) => <li key={i}>{String(v)}</li>)}</ul>
                : <PropertyValue value={props[k]} relationHref={relationHref} />}
            </div>
          </div>
        ))}
      </div>
    </BrainCard>
  );
}

// v0.19: who wrote it — the server stamps the author, session, model and harness;
// origin names the software that wrote it. Shown at the very bottom of the
// drawer: it matters less than the engram itself.
function Provenance({ engram }: { engram: Engram }) {
  const parts = [
    engram.origin && `origin ${engram.origin}`,
    engram.model && `model ${engram.model}`,
    engram.harness && `via ${engram.harness}`,
    engram.session_id && `session ${engram.session_id.slice(0, 8)}`,
  ].filter(Boolean) as string[];
  if (parts.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
      {parts.map((p) => <span key={p}>{p}</span>)}
    </div>
  );
}

const LEARNING_STATE_TEXT: Record<LearningState["state"], { label: string; hint: string }> = {
  collecting: { label: "collecting", hint: "Not ripe yet: it needs evidence from two sessions, one from the user." },
  ripe: { label: "ripe", hint: "Ripe: the agent asks at a natural stop whether to make it a rule." },
  unclear: { label: "unclear", hint: "Contradicting evidence is open until the lesson is sharpened." },
  paused: { label: "paused", hint: "The user declined a rule; the question waits for two more incidents." },
};

function LearningBadge({ state }: { state: LearningState }) {
  const t = LEARNING_STATE_TEXT[state.state];
  // Ripe is the state that leads somewhere (a rule): it gets the strong edge; the rest stay grey.
  return (
    <span
      title={`${t.hint} · ${state.supporting_sessions} session${state.supporting_sessions === 1 ? "" : "s"}${state.from_user ? ", from the user" : ""}`}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-1.5 text-caption font-medium uppercase tracking-label",
        state.state === "ripe" ? "border-foreground text-foreground" : "border-border text-muted-foreground",
      )}
    >
      {t.label}
    </span>
  );
}

export function entryDate(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const { date } = inputStamp(at);
  return date;
}

// v0.19: a learning's evidence and the review confirmations (a task's journal
// has its own card).
function EntriesCard({ engram, entries }: { engram: Engram; entries: Entry[] }) {
  const title = engram.type === "learning" ? "Evidence" : entries.every((e) => e.kind === "review") ? "Reviews" : "Entries";
  return (
    <BrainCard className="px-4 py-3">
      <CardTitle>{title} · {entries.length}, newest first</CardTitle>
      <ol className="flex flex-col gap-2.5">
        {[...entries].reverse().map((e) => (
          <li key={e.id} className="text-ui">
            <div className="flex flex-wrap items-center gap-x-2.5 text-caption text-muted-foreground">
              <span>{entryDate(e.at)}</span>
              {e.author && <span>{e.author}</span>}
              {e.kind === "evidence" && e.source && <span>source: {e.source}</span>}
              {e.kind === "evidence" && e.stance && e.stance !== "supports" && (
                <span className="rounded-full border border-border px-1.5 text-caption">{e.stance}</span>
              )}
              {e.session_id && <span>session {e.session_id.slice(0, 8)}</span>}
            </div>
            <div className={e.kind === "change" ? "mt-0.5 text-caption text-muted-foreground" : "mt-0.5 whitespace-pre-wrap text-foreground"}>
              {e.kind === "review" ? `confirmed: ${e.text}` : e.text}
            </div>
            {e.quote && <blockquote className="mt-1 border-l-2 border-border pl-2 text-caption italic text-muted-foreground">“{e.quote}”</blockquote>}
          </li>
        ))}
      </ol>
    </BrainCard>
  );
}
