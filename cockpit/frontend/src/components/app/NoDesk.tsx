// The desk area while the space shown has no desk open: its last desk was closed (task
// close-last-desk-of-a-space). The space stays shown, its brain works as before; a desk is made
// here, or by whatever needs one (a new session, a task opened on this desk).
import { Plus } from 'lucide-react';

import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';
import * as paneStore from '@/stores/usePaneStore';
import { useActiveSpace } from '@/stores/useSpaceStore';

export function NoDesk() {
  const space = useActiveSpace();
  const spaceId = paneStore.useActiveSpaceId();
  const newDesk = () => paneStore.createDesk({ name: 'Desk 1', spaceId });
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <p className="m-0 text-body text-muted-foreground">{space ? `No desk open in ${space.name}.` : 'No desk open.'}</p>
      <button
        type="button"
        onClick={newDesk}
        className={cn('inline-flex h-(--target-comfortable) items-center gap-2 rounded-lg border border-border bg-card px-3 text-body font-medium text-foreground hover:bg-(--color-v2-sidebar-hover)', FOCUS)}
      >
        <Plus aria-hidden className="size-4" />
        New desk
      </button>
    </div>
  );
}
