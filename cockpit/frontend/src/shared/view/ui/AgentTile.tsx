import { cn } from '@/lib/utils';

/** The letter on an agent's tile: the first letter of its name, "?" when it has none. */
export const agentLetter = (name: string): string => (name.trim()[0] ?? '?').toUpperCase();

/**
 * An agent's tile, so an agent looks like an agent: its first letter in a rounded square, where a person gets a round
 * avatar. While the agent works, a pulsing dot sits on the tile's corner. Used in the Inbox's Running rows and the chat
 * header. Without a `label` the tile is decoration beside the agent's name; with one it is an image that says it
 * ("Atlas, working").
 */
export function AgentTile({ name, working = false, label, className }: {
  name: string;
  working?: boolean;
  /** The tile's accessible name, when no text beside it names the agent. */
  label?: string;
  className?: string;
}) {
  return (
    <span
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
      data-working={working || undefined}
      className={cn(
        'relative inline-grid size-(--size-agent-tile) shrink-0 place-items-center rounded-(--radius-agent-tile) bg-muted text-caption leading-none font-bold text-foreground',
        className,
      )}
    >
      {agentLetter(name)}
      {working && (
        <span className="absolute top-(--offset-agent-pulse) right-(--offset-agent-pulse) size-(--size-agent-pulse) animate-(--animate-v2-pulse) rounded-full bg-foreground ring-(length:--width-agent-pulse-ring) ring-card" />
      )}
    </span>
  );
}
