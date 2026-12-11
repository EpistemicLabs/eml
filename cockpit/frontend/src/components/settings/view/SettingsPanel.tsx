import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** A group on the plugin page: its heading, then its lines between hairlines, flat like every settings group. */
export default function SettingsPanel({ title, description, children, className }: { title: ReactNode; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-w-0 flex-col', className)}>
      <div className="mb-1.5">
        <h3 className="flex items-center gap-2 text-ui font-semibold text-(--color-v2-faint)">{title}</h3>
        {description && <p className="mt-0.5 text-ui leading-4.5 text-(--color-v2-faint)">{description}</p>}
      </div>
      <div className="flex flex-col border-t border-border *:border-b *:border-border">{children}</div>
    </section>
  );
}

/** A line in a panel: a label with a note under it, and controls on the right (under it on a phone, unless `inline`). */
export function SettingsPanelLine({ label, note, children, noteClassName, inline }: { label: ReactNode; note?: ReactNode; children?: ReactNode; noteClassName?: string; inline?: boolean }) {
  return (
    <div className={cn('flex items-center gap-x-5 gap-y-2 py-2.5', !inline && 'max-md:flex-col max-md:items-stretch')}>
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium text-foreground">{label}</div>
        {note && <div className={cn('mt-px text-ui leading-4.5 text-(--color-v2-faint)', noteClassName)}>{note}</div>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
