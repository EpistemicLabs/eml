// The task's mode in a session's chat header, on a desk pane and in a task window (decision session-kind-follows-task-delegate):
// "with you" or "works alone", next to who works on it. Clicking it offers the one action that switches it: Take over on a task the
// agent works on alone, only in the task's own session (the one Take over takes over), and Delegate on one that is
// with its owner (only with a name and a goal). Delegate lets the agent carry on in the task's own session when it can,
// else it starts a new one; the confirmation says which. Both can be undone for a few seconds.
import { useState, type ReactNode } from 'react';

import { ChevronDown, Sparkle } from 'lucide-react';

import { agentName, ownAgent, type BoardTask, canDelegate, type CommandAnswer, handOver, modeWords, takeOver, takeOverDone, taskMode, undo, useTaskBoard } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { durationMs } from '@/lib/time';
import { Menu, type MenuItem } from '@/shared/view/ui';
import { Toast, type ToastMessage } from '@/shared/view/ui/Toast';

const OPEN = new Set(['planned', 'active']);

/** The one action that switches the task's mode from the chip in `sessionId`'s header, or null when none fits there. */
export function modeAction(task: BoardTask, agents: string[], sessionId: string | null, homeAgent = agents[0]): { label: string; run: () => Promise<CommandAnswer>; done: string } | null {
  const own = task.ownSession && task.ownSession.sessionId === sessionId ? task.ownSession : null;
  if (taskMode(task) === 'alone') {
    // Another session on the task (a helper, a job's run, an older one) is not what Take over takes over.
    return own ? { label: 'Take over', run: () => takeOver(task), done: takeOverDone(task.delegate) } : null;
  }
  const agent = task.handTo && agents.includes(task.handTo) ? task.handTo : homeAgent;
  if (!agent || !canDelegate(task)) return null;
  const checkpoint = (task.checkpoint as 'before' | 'after' | 'none' | undefined) ?? 'after';
  return {
    label: `Delegate to ${agentName(agent)} (checkpoint ${checkpoint})`,
    run: () => handOver(task, { mode: 'now', delegate: agent, checkpoint }),
    // The host continues the task's own session when it can (host domain/own-session.ts), which may be another one.
    done: own?.continues ? `Delegated: ${agentName(agent)} carries on in this session alone once Undo is over.`
      : task.ownSession?.continues ? `Delegated: ${agentName(agent)} carries on in the task's own session once Undo is over.`
        : `Delegated: ${agentName(agent)} starts in a new session once Undo is over.`,
  };
}

/** What a chat header needs of the task's mode: who the chat is with, the mode in words, and the menu that switches it. */
export type ModeMenu = { partner: string; mode: string; items: MenuItem[]; toast: ReactNode };

export function useModeMenu(taskId: string | null | undefined, sessionId: string | null): ModeMenu | null {
  const { data: board, refetch } = useTaskBoard();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const task = taskId ? board?.tasks.find((t) => t.id === taskId) : undefined;
  if (!board || !task || !OPEN.has(task.status)) return null;
  const say = (text: string, action?: ToastMessage['action'], until?: string) => setToast({ id: crypto.randomUUID(), text, action, until, ms: durationMs('--duration-toast') });
  const space = board.spaces.find((s) => s.id === task.spaceId);
  const agents = space?.agents ?? [];
  const own = ownAgent(space);
  const action = modeAction(task, agents, sessionId, own);
  const items: MenuItem[] = action ? [{
    label: action.label,
    onSelect: () => {
      void action.run().then((answer) => {
        void refetch();
        if (!answer.ok) { say(answer.message); return; }
        say(action.done, { label: 'Undo', run: () => { void undo(answer.opId).then((u) => { void refetch(); say(u.ok ? 'Undone. The task is back as it was.' : u.message); }); } }, answer.undoUntil);
      });
    },
  }] : [];
  return {
    // Who the chat is with: the agent of this session's run, else the task's delegate, else this home's agent in the space.
    partner: agentName(task.runs?.find((r) => r.id === sessionId)?.agent ?? task.delegate ?? own),
    mode: modeWords(task),
    items,
    // Only while it has something to say: the task window has its own message line already.
    toast: toast && <Toast message={toast} onDone={(id) => setToast((t) => (t?.id === id ? null : t))} />,
  };
}

/**
 * The phone chat header's middle (mockup v4): the name over "agent · <mode> ⌄", both one button that opens the mode
 * menu. Without an open task (a session of its own, a closed task) the name stands over `subtitle`, not clickable.
 */
export function ModeTitle({ menu, name, subtitle }: { menu: ModeMenu | null; name: string; subtitle?: string }) {
  const lines = (sub: ReactNode) => (
    <span className="flex min-w-0 flex-col text-left leading-4">
      <b className="truncate text-body font-semibold text-foreground">{menu?.partner ?? name}</b>
      {sub && <span className="flex min-w-0 items-center gap-0.5 text-ui text-(--color-v2-faint)">{sub}</span>}
    </span>
  );
  if (!menu) return lines(subtitle && <span className="truncate">{subtitle}</span>);
  const sub = <><span className="truncate">{`agent · ${menu.mode}`}</span>{menu.items.length > 0 && <ChevronDown aria-hidden className="size-3 shrink-0" />}</>;
  return (
    <>
      {menu.items.length > 0 ? (
        <Menu label={`${menu.partner}, agent, ${menu.mode}. Change the mode`} items={menu.items} align="start"
          className="flex size-auto h-(--target-touch) w-auto min-w-0 items-center justify-start rounded-lg px-1 hover:bg-muted">
          {lines(sub)}
        </Menu>
      ) : <span className="min-w-0 px-1">{lines(sub)}</span>}
      {menu.toast}
    </>
  );
}

/**
 * `withAgent` (a desk pane, whose title is the task): who works on it goes before the chip, and the pane's width decides
 * how much shows (mockup ChatHeaderDesk): wide "✦ Atlas  with you ⌄", medium "✦ with you ⌄", narrow "✦ ⌄". The task
 * window names the agent itself (its tile and name) and shows the chip alone, in the faint grey and saying what the
 * partner is: "agent · works alone ⌄".
 */
export function ModeChip({ taskId, sessionId, withAgent = false }: { taskId: string | null | undefined; sessionId: string | null; withAgent?: boolean }) {
  const menu = useModeMenu(taskId, sessionId);
  if (!menu) return null;
  const { partner, mode, items } = menu;
  const chip = (
    <>
      {withAgent && <Sparkle aria-hidden className="size-3 shrink-0 @xl/pane:hidden" />}
      <span className={cn(withAgent && 'hidden @sm/pane:inline')}>{withAgent ? mode : `agent · ${mode}`}</span>
      {items.length > 0 && <ChevronDown aria-hidden className="size-3 shrink-0" />}
    </>
  );
  // A desk pane's chip is a grey pill; the task window's is a quiet line of the header, with the menu's hover ground.
  const CHIP = withAgent ? 'inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 text-caption font-medium'
    : 'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-ui text-(--color-v2-faint)';
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        {withAgent && <span aria-hidden className="h-4 w-px shrink-0 bg-border" />}
        {withAgent && (
          <span className="hidden shrink-0 items-center gap-1 text-ui whitespace-nowrap text-muted-foreground @xl/pane:flex">
            <Sparkle aria-hidden className="size-3.5" />{partner}
          </span>
        )}
        {items.length > 0 ? (
          <Menu label={`${partner} · ${mode}: change`} items={items} align="start" className={cn(CHIP, 'size-auto min-h-(--target-min) w-auto')}>
            {chip}
          </Menu>
        ) : (
          <span title={`${partner} · ${mode}`} className={cn(CHIP, 'min-h-(--target-min)', withAgent && 'text-muted-foreground')}>{chip}</span>
        )}
      </span>
      {menu.toast}
    </>
  );
}
