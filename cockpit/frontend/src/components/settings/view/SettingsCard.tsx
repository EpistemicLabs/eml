import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

type SettingsCardProps = {
  children: ReactNode;
  className?: string;
  divided?: boolean;
};

/**
 * A group's rows, without a box: a hairline above the first row and one under each row (`divided`), or one under
 * the whole block. The rows sit flush with the group's heading.
 */
export default function SettingsCard({ children, className, divided }: SettingsCardProps) {
  return (
    <div
      data-settings-rows
      className={cn('border-t border-border', divided ? '*:border-b *:border-border' : 'border-b', className)}
    >
      {children}
    </div>
  );
}

const SKELETON_WIDTHS = ['w-4/5', 'w-1/2', 'w-11/12', 'w-2/5', 'w-3/4'];

/** While a group loads: faint bars where its rows will be, between the same hairlines. */
export function SettingsLoading({ rows = 3, label = 'Loading…' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="border-t border-border *:border-b *:border-border">
      {SKELETON_WIDTHS.slice(0, rows).map((width) => (
        <div key={width} className="py-3.5"><span aria-hidden className={`block h-3 rounded-sm bg-(--color-v2-band) ${width}`} /></div>
      ))}
    </div>
  );
}
