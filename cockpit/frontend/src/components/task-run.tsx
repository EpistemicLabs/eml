// v0.17 task runs (task cockpit-task-runs): start a session from a task that
// advances it stage by stage, stopping at a checkpoint after each stage (skill
// task-run). The run is a worker pane (addWorkerPane) on the desk the user
// picks; its first message names the task. The host ledger records the task id,
// so a running run shows here and a task has at most one run.
import { useMemo } from "react";
import { MessageSquare, Play } from "lucide-react";
import { useWritable } from "@/stores/useTeamStore";
import { useActiveSpace } from "@/stores/useSpaceStore";
import { newOpId } from "@/lib/task-board";
import { NO_MISSION, openNewTask } from "@/lib/new-task";

import { BrainCard } from "@/components/brain/ui";
import type { Engram } from "@/lib/types";
import type { Project, ProjectSession } from "@/types/app";
import { openInPane } from "@/stores/usePaneStore";
import { cn } from "@/lib/utils";
import { BUTTON, LABEL, PRIMARY } from "@/shared/view/ui";

function CardTitle({ children }: { children: React.ReactNode }) {
  return <div className={cn(LABEL, "mb-2")}>{children}</div>;
}

/** The run session of a task, across all projects. */
function findRun(projects: Project[], taskId: string): { project: Project; session: ProjectSession } | null {
  for (const project of projects) {
    const session = project.sessions?.find((s) => s.taskId === taskId);
    if (session) return { project, session };
  }
  return null;
}

/** The project a task belongs to: its scope project.<id> as a brain project. */
function projectOfTask(projects: Project[], engram: Engram): Project | undefined {
  const brainId = engram.scope.startsWith("mission.") ? engram.scope.slice("mission.".length) : null;
  return brainId ? projects.find((p) => p.brainProjectId === brainId) : undefined;
}

export function runPrompt(engram: Engram, extra: string): string {
  const name = engram.title ? `${engram.title} (id ${engram.id})` : `id ${engram.id}`;
  const line = extra.trim();
  return `Use the task-run skill for task ${name}.${line ? `\n\n${line}` : ""}`;
}

export function TaskRunCard({ engram, projects, onStarted, background = false }: {
  engram: Engram;
  projects: Project[];
  onStarted?: () => void;
  /** Opens on Autonomous (the Tasks view, where the run's chat shows next to the task); else on With you. */
  background?: boolean;
}) {
  const run = useMemo(() => findRun(projects, engram.id), [projects, engram.id]);
  const defaultProject = useMemo(() => projectOfTask(projects, engram), [projects, engram]);
  // A shared brain that is not live takes no write; a run would write (useTeamStore).
  const brain = useWritable();
  const activeSpace = useActiveSpace();

  if (engram.status !== "planned" && engram.status !== "active") return null;

  if (run) {
    return (
      <BrainCard className="px-4 py-3">
        <CardTitle>Task run</CardTitle>
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 flex-1 text-ui text-muted-foreground">
            Runs in session <span className="text-foreground">{run.session.summary || run.session.id.slice(0, 8)}</span>
            {" · "}
            {run.project.displayName}
          </span>
          <button
            type="button"
            onClick={() => {
              openInPane({ surface: "session", projectId: run.project.projectId, sessionId: run.session.id });
              onStarted?.();
            }}
            className={cn(BUTTON, "shrink-0 gap-1.5 px-3 text-ui")}
          >
            <MessageSquare aria-hidden className="size-3.5" />
            Open run
          </button>
        </div>
      </BrainCard>
    );
  }

  // Advance task opens the New task window on this task: With you starts the run in a desk, Autonomous on the host.
  // Its first message is the task-run prompt either way.
  const advance = () => {
    // A task of the space (scope global) runs in the space's own folder (decision space-level-tasks-allowed).
    const projectId = engram.scope === "global" ? NO_MISSION : defaultProject?.projectId ?? projects[0]?.projectId;
    if (!projectId || !activeSpace) return;
    const title = engram.title ?? "Task run";
    openNewTask({ existing: {
      taskId: engram.id, spaceId: activeSpace.id, mode: background ? "alone" : "with_me",
      advance: { prompt: runPrompt(engram, ""), projectId, title, promptByUser: false, opId: newOpId() },
    } });
    if (!background) onStarted?.();
  };

  return (
    <BrainCard className="px-4 py-3">
      <CardTitle>Task run</CardTitle>
      {/* the button sits right of the description, so the card stays two lines high */}
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 flex-1 text-ui text-muted-foreground">
          A session advances this task stage by stage and stops at a checkpoint after each.
        </span>
        <button
          type="button"
          onClick={advance}
          disabled={!brain.writable || !activeSpace || projects.length === 0}
          title={brain.reason ?? undefined}
          className={cn(PRIMARY, "shrink-0 gap-1.5 px-3 text-ui")}
        >
          <Play aria-hidden className="size-3.5" />
          Advance task
        </button>
      </div>
    </BrainCard>
  );
}
