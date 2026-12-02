// The new sidebar's rows (mockup SidebarV2): every row has the same columns — lead icon, label,
// then the marker or shortcut column — so markers and shortcuts line up. Tokens only.
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

export const V2_ROW = cn(
  'flex h-(--size-v2-row) w-full min-w-0 items-center gap-2 rounded-md pr-1.5 pl-2 text-left text-body text-muted-foreground',
  'hover:bg-(--color-v2-sidebar-hover) hover:text-foreground aria-[current=page]:bg-card aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-card',
  FOCUS,
);
export const V2_LEAD = 'grid w-(--size-v2-lead) flex-shrink-0 place-items-center';
export const V2_LABEL = 'min-w-0 flex-1 truncate';
export const V2_KEYCOL = 'flex w-(--size-v2-key) flex-shrink-0 items-center justify-end';
export const V2_KBD = 'relative inline-flex rounded border border-border bg-card px-1 font-code text-caption leading-4 text-(--color-v2-faint)';
export const V2_TAG = 'flex-shrink-0 rounded border border-border px-1 font-code text-caption leading-4 text-(--color-v2-faint)';
export const V2_ICON_BUTTON = cn('grid size-7 flex-shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-sidebar-hover) hover:text-foreground', FOCUS);
export const V2_RENAME = 'h-(--size-v2-row) w-full min-w-0 rounded-md border border-input bg-card px-2 text-body text-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-(--focus-offset) focus-visible:outline-ring';
