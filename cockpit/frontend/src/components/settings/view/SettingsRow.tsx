import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

type SettingsRowProps = {
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
  /**
   * The control is short (a switch, a value, one small button): it stays on the right on a phone too. Without it a
   * phone puts the control under the label, where a segmented control or a field with buttons has room.
   */
  inline?: boolean;
  /** The control under the label at every width: for a row in a narrow card, where side by side squeezes the label. */
  stacked?: boolean;
};

/** A row: the label (medium) with a faint description under it, the control on the right. */
export default function SettingsRow({ label, description, children, className, inline, stacked }: SettingsRowProps) {
  return (
    <div
      className={cn(
        'flex items-center gap-x-5 gap-y-2 py-2.5',
        stacked ? 'flex-col items-stretch' : !inline && 'max-md:flex-col max-md:items-stretch',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium text-foreground">{label}</div>
        {description && <div className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">{description}</div>}
      </div>
      {children != null && children !== false && (
        <div className={cn('flex max-w-full flex-shrink-0 flex-wrap items-center justify-end gap-2', stacked ? 'justify-start' : !inline && 'max-md:justify-start')}>
          {children}
        </div>
      )}
    </div>
  );
}
