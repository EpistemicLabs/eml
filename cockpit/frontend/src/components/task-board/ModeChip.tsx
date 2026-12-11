// The task's mode in a session's chat header, on a desk pane, in a task window and in the task panel's top row
// (decisions task-mode-term-autonomous-with-you, task-agent-and-mode-fields): "autonomous" or "with you", next to who works
// on it. Clicking it offers what changes it: on an autonomous task Change autonomous settings… (the Autonomous dialog:
// the New task window on the task, agent, checkpoint, when) and Switch to with you (its own session is the owner's after
// the turn it is in; undo for a few seconds); on one that is with its owner Switch to autonomous…, which opens the same
// dialog (with a goal when it has none). Decision 4e85c9b7.
import { useState, type ReactNode } from 'react';

import { ChevronDown, Sparkle } from 'lucide-react';

import { openNewTask } from '@/lib/new-task';
import { agentName, ownAgent, type Board, type BoardTask, canGoAutonomous, type CommandAnswer, modeWords, taskMode, undo, useTaskBoard, withYou, withYouDone } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { durationMs } from '@/lib/time';
import { Menu, type MenuItem } from '@/shared/view/ui';
import { Toast, type ToastMessage } from '@/shared/view/ui/Toast';

const OPEN = new Set(['planned', 'active']);

/**
 * The one action that switches the task's mode, or null when none fits: Switch to with you on an autonomous task (it
 * runs at once, with undo), Switch to autonomous… on a task with a name that is with its owner (it opens the dialog).
 */
export function modeAction(task: BoardTask, homeAgent?: string, onAutonomous?: () => void): { label: string; run: () => Promise<CommandAnswer>; done: string } | { label: string; open: () => void } | null {
  if (taskMode(task) === 'autonomous') return { label: 'Switch to with you', run: () => withYou(task), done: withYouDone(task.agent ?? homeAgent) };
  if (!canGoAutonomous(task)) return null;
  return { label: 'Switch to autonomous…', open: onAutonomous ?? (() => autonomousDialog(task)) };
}

/** The Autonomous dialog on the task: the New task window, agent, checkpoint, when (and a goal when it has none). */
const autonomousDialog = (task: BoardTask) => openNewTask({ existing: { taskId: task.id, spaceId: task.spaceId, task, mode: 'alone' } });

/** What a chat header needs of the task's mode: who the chat is with, the mode in words, and the menu that switches it. */
export type ModeMenu = { partner: string; mode: string; items: MenuItem[]; toast: ReactNode };

/** `given`: the board and task the caller has already (the task panel's), read when the shared query has not got them. */
/** `onAutonomous`: how the caller opens the Autonomous dialog (the task panel's sends the open question along); else the New task window opens on the task. */
export function useModeMenu(taskId: string | null | undefined, sessionId: string | null, given?: { board?: Board; task?: BoardTask }, onAutonomous?: () => void): ModeMenu | null {
  const { data, refetch } = useTaskBoard();
  const board = data ?? given?.board;
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const task = taskId ? board?.tasks.find((t) => t.id === taskId) ?? (given?.task?.id === taskId ? given.task : undefined) : undefined;
  if (!task || !OPEN.has(task.status)) return null;
  const say = (text: string, action?: ToastMessage['action'], until?: string) => setToast({ id: crypto.randomUUID(), text, action, until, ms: durationMs('--duration-toast') });
  const space = board?.spaces.find((s) => s.id === task.spaceId);
  const own = ownAgent(space);
  const action = modeAction(task, own, onAutonomous);
  const settings: MenuItem[] = taskMode(task) === 'autonomous' ? [{ label: 'Change autonomous settings…', onSelect: onAutonomous ?? (() => autonomousDialog(task)) }] : [];
  const items: MenuItem[] = [...settings, ...(action ? [{
    label: action.label,
    onSelect: () => {
      if ('open' in action) { action.open(); return; }
      void action.run().then((answer) => {
        void refetch();
        if (!answer.ok) { say(answer.message); return; }
        say(action.done, { label: 'Undo', run: () => { void undo(answer.opId).then((u) => { void refetch(); say(u.ok ? 'Undone. The task is back as it was.' : u.message); }); } }, answer.undoUntil);
      });
    },
  }] : [])];
  return {
    // Who the chat is with: the agent of this session's run, else the task's agent, else this home's agent in the space.
    partner: agentName(task.runs?.find((r) => r.id === sessionId)?.agent ?? task.agent ?? own),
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
          className="flex size-auto h-(--target-touch) w-auto min-w-0 items-center justify-start rounded-lg px-1 hover:bg-(--color-v2-hover)">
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
 * partner is: "agent · autonomous ⌄". `bare` (the task panel's Owner · Agent row): the mode alone, "autonomous ⌄".
 */
export function ModeChip({ taskId, sessionId, withAgent = false, bare = false, board, task, onAutonomous }: { taskId: string | null | undefined; sessionId: string | null; withAgent?: boolean; bare?: boolean; board?: Board; task?: BoardTask; onAutonomous?: () => void }) {
  const menu = useModeMenu(taskId, sessionId, { board, task }, onAutonomous);
  if (!menu) return null;
  const { partner, mode, items } = menu;
  const chip = (
    <>
      {withAgent && <Sparkle aria-hidden className="size-3 shrink-0 @xl/pane:hidden" />}
      <span className={cn(withAgent && 'hidden @sm/pane:inline')}>{withAgent || bare ? mode : `agent · ${mode}`}</span>
      {items.length > 0 && <ChevronDown aria-hidden className="size-3 shrink-0" />}
    </>
  );
  // A desk pane's chip is a grey pill; the task window's is a quiet line of the header, with the menu's hover ground.
  const CHIP = withAgent ? 'inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 text-caption font-medium'
    : bare ? 'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1 text-ui font-medium text-foreground'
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
