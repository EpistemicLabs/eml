import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

type SettingsSectionProps = {
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
};

/** A group: its heading (small, faint, semibold) and description, then its rows. */
export default function SettingsSection({ title, description, children, className }: SettingsSectionProps) {
  return (
    <section className={cn('flex min-w-0 flex-col', className)}>
      {(title || description) && (
        <div className="mb-1.5">
          {title && <h3 className="flex items-center gap-2 text-ui font-semibold text-(--color-v2-faint)">{title}</h3>}
          {description && <p className={cn('max-w-measure text-ui leading-4.5 text-(--color-v2-faint)', title && 'mt-0.5')}>{description}</p>}
        </div>
      )}
      {children}
    </section>
  );
}
