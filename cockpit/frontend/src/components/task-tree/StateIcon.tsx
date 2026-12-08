// The state icon of a task: one shape per state, colour only where the viewer is needed (green) or something stopped
// (red). The task column, its tree, its timeline and the Inbox's Next runs use it.
import { cn } from '@/lib/utils';
import { stoppedRun, taskState, type TaskLike } from '@/components/tasks-card/taskTree';

export type StateIconKind = 'you' | 'stopped' | 'working' | 'quiet' | 'planned' | 'done' | 'dropped';

/** you: waits for you · stopped: stopped or stuck · working · quiet · planned · done · dropped or replaced (taskState decides). */
export const stateIconOf = (task: TaskLike): StateIconKind => taskState(task).icon;

/** The task's agent stopped (its run failed): what the Inbox calls "Stopped". */
export { stoppedRun };

const COLOUR: Record<StateIconKind, string> = {
  you: 'text-status-you',
  stopped: 'text-status-stopped',
  working: 'animate-(--animate-v2-pulse) text-foreground',
  quiet: 'text-(--color-v2-faint)',
  planned: 'text-(--color-v2-faint)',
  done: 'text-(--color-v2-faint)',
  dropped: 'text-(--color-v2-faint)',
};

/** Each state as a word: the icon's tooltip and what a screen reader says where no word stands next to it (UI11). */
export const STATE_WORD: Record<StateIconKind, string> = {
  you: 'Your move',
  stopped: 'Stopped',
  working: 'Working',
  quiet: 'Quiet',
  planned: 'Not started',
  done: 'Done',
  dropped: 'Dropped',
};

/**
 * Drawn on a 12-unit grid at --size-state-icon. you and stopped: a ring with a dot inside, in their hue · working: a
 * smaller filled dot that pulses · quiet: a ring · planned: a dotted ring · done: a ring with a tick · dropped: a ring
 * struck through. The quiet shapes are in the faint grey.
 * `label`: the word it says (STATE_WORD[kind] with `label` true) as tooltip and to a screen reader; without it the icon
 * is hidden from them, for where a word stands next to it. `glyph`: a column head's grey glyph (decision 6112ec0e),
 * the same shape in the head grey and without the pulse.
 */
export function StateIcon({ kind, label, glyph = false, className }: { kind: StateIconKind; label?: string | boolean; glyph?: boolean; className?: string }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 } as const;
  const word = label === true ? STATE_WORD[kind] : label || undefined;
  return (
    <svg viewBox="0 0 12 12" data-kind={kind} {...(word ? { role: 'img', 'aria-label': word } : { 'aria-hidden': true })}
      className={cn('block size-(--size-state-icon) shrink-0', glyph ? 'text-muted-foreground' : COLOUR[kind], className)}>
      {word && <title>{word}</title>}
      {kind === 'working' ? <circle cx="6" cy="6" r="4" fill="currentColor" />
        : kind === 'planned' ? <circle cx="6" cy="6" r="5" {...stroke} strokeDasharray="1.2 1.8" strokeLinecap="round" />
          : <circle cx="6" cy="6" r="5" {...stroke} />}
      {(kind === 'you' || kind === 'stopped') && <circle cx="6" cy="6" r="2.5" fill="currentColor" />}
      {kind === 'done' && <path d="M3.7 6.2 5.3 7.8 8.4 4.4" {...stroke} strokeLinecap="round" strokeLinejoin="round" />}
      {kind === 'dropped' && <path d="M2.6 9.4 9.4 2.6" {...stroke} strokeLinecap="round" />}
    </svg>
  );
}
