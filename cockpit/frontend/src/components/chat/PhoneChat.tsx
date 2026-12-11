// The one chat of the phone (decision phone-chat-floating-glass-top, mockup v4): a full screen with one solid header row,
// the session's conversation under it and the shared composer at the bottom, exactly as on a desk. The Inbox's task
// chat, a session opened from the Inbox and a desk's chat pane are all this component, so they look alike.
// The header (ChatHeader): what leads (‹ back in the Inbox, ☰ on a desk), the agent's tile, its name over
// "agent · <mode> ⌄" (the mode menu), then Open on desk and ⋯ where the caller gives them.
// ChatBar is the task screen's way into this chat: pinned at its bottom, with the chat's last line.
import type { ReactNode, Ref } from 'react';
import { ChevronRight } from 'lucide-react';

import { ModeTitle, useModeMenu } from '@/components/task-board/ModeChip';
import { cn } from '@/lib/utils';
import { AgentTile, FOCUS, PhoneHeader, PhoneScreen } from '@/shared/view/ui';
import { useTurnStore } from '@/stores/useTurnStateStore';

export interface ChatHeaderProps {
  /** ‹ back to the task or the Inbox, or ☰ on a desk. */
  leading: ReactNode;
  /** The agent the chat is with, when the caller knows it; else the task's agent. No tile when neither is known. */
  agent?: string | null;
  /** Whether that agent works now (its tile pulses); else the session's live turn says it. */
  working?: boolean;
  /** The name on the first line where the task names no agent: the session's name. */
  name: string;
  /** The second line where the task has no mode to switch (a session of its own, a closed task). */
  subtitle?: string;
  /** The open task the chat belongs to: its mode is the second line and its menu. */
  taskId?: string | null;
  sessionId: string | null;
  /** Open on desk (DeskTool), where the chat can go to a desk. */
  desk?: ReactNode;
  /** The ⋯ menu: the task's sessions in the Inbox, the pane's actions on a desk. */
  menu?: ReactNode;
}

export function ChatHeader({ leading, agent, working, name, subtitle, taskId, sessionId, desk, menu }: ChatHeaderProps) {
  const mode = useModeMenu(taskId, sessionId);
  const live = useTurnStore().turns[sessionId ?? '']?.state === 'working';
  const tile = agent ?? mode?.partner;
  return (
    <PhoneHeader leading={leading} trailing={(desk || menu) && <>{desk}{menu}</>}>
      {tile && <AgentTile name={tile} working={working ?? live} />}
      <ModeTitle menu={mode} name={agent ?? name} subtitle={subtitle} />
    </PhoneHeader>
  );
}

export function PhoneChat({ id, ref, children, ...header }: ChatHeaderProps & {
  id?: string;
  /** The screen, for putting the cursor in its composer (focusReply). */
  ref?: Ref<HTMLElement>;
  /** The conversation (SessionChat), or what stands in for it when there is none. */
  children: ReactNode;
}) {
  return (
    <PhoneScreen label="Session" id={id} ref={ref} header={<ChatHeader {...header} />}>
      {children}
    </PhoneScreen>
  );
}

/** "Chat with <agent>" pinned under a task on a phone: the agent's tile, the chat's last line, and › into the chat. */
export function ChatBar({ agent, working, line, onOpen }: { agent: string; working: boolean; line: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-label={`Open the chat with ${agent}`}
      className={cn('flex min-h-(--size-phone-bar) w-full items-center gap-2.5 border-t border-border bg-card py-1 pr-1 pl-3.5 text-left text-ui hover:bg-(--color-v2-hover)', FOCUS)}>
      <AgentTile name={agent} working={working} />
      <span className="flex min-w-0 flex-1 flex-col leading-4">
        <b className="truncate text-body font-semibold">Chat with {agent}</b>
        <span className="truncate text-(--color-v2-faint)">{line}</span>
      </span>
      <span aria-hidden className="grid size-(--target-touch) shrink-0 place-items-center text-muted-foreground"><ChevronRight className="size-4.5" strokeWidth={1.8} /></span>
    </button>
  );
}
