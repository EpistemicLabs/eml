// A page's header row (Brain, Tasks, Inbox, Missions): the title, then what the page puts beside it.
import type { ReactNode } from 'react';

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 flex-shrink-0 items-center gap-4 border-b border-border bg-card px-5">
      <h1 className="m-0 text-heading font-semibold text-foreground">{title}</h1>
      {children}
    </div>
  );
}
