// Missions: its header and a calm "Coming soon" until the page has content (decision slice-1-sidebar-details;
// Dominik 2026-12-03). The sidebar's Missions row stays as it is.
import { PageHeader } from '@/shared/view/ui';

export function MissionsPage() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <PageHeader title="Missions" />
      <p className="m-auto text-body text-muted-foreground">Coming soon</p>
    </div>
  );
}
