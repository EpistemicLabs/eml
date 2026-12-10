import { useId, type ReactNode, type Ref } from 'react';

import { cn } from '@/lib/utils';

type SettingsSectionProps = {
  title?: ReactNode;
  description?: ReactNode;
  /** A control at the right of the heading (a group's "Add"); not part of its name. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The section itself, focusable from code (a link that opens the page at this group). */
  sectionRef?: Ref<HTMLElement>;
};

/** A group: its heading (small, faint, semibold) and description, then its rows. Its heading names it for a reader. */
export default function SettingsSection({ title, description, action, children, className, sectionRef }: SettingsSectionProps) {
  const headingId = useId();
  return (
    <section
      ref={sectionRef}
      tabIndex={sectionRef ? -1 : undefined}
      aria-labelledby={title ? headingId : undefined}
      className={cn('flex min-w-0 flex-col', sectionRef && 'outline-none', className)}
    >
      {(title || description) && (
        <div className="mb-1.5">
          {title && (
            <div className="flex items-center gap-2">
              <h3 id={headingId} className="flex min-w-0 flex-1 items-center gap-2 text-ui font-semibold text-(--color-v2-faint)">{title}</h3>
              {action}
            </div>
          )}
          {description && <p className={cn('max-w-measure text-ui leading-4.5 text-(--color-v2-faint)', title && 'mt-0.5')}>{description}</p>}
        </div>
      )}
      {children}
    </section>
  );
}
