// "New task" opens its own window (decision slice-1-build-choices). For now it holds today's New
// session form unchanged (space, project, agent, prompt; Open or Background); what the window finally
// holds is worked out later. A start that fails says why in the window, as the old sidebar did
// under the form, and the form keeps what was typed.
import { useState } from 'react';

import { SidebarErrorLine } from '@/components/sidebar/view/subcomponents/SidebarChrome';
import { SidebarNewSession } from '@/components/sidebar/view/subcomponents/SidebarNewSession';
import type { SidebarError } from '@/components/sidebar/types';
import { Dialog, DialogContent, DialogTitle } from '@/shared/view/ui';

export function NewTaskDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [error, setError] = useState<SidebarError | null>(null);
  const close = () => { setError(null); onClose(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className="max-w-(--size-v2-new-task) rounded-xl p-2">
        <DialogTitle className="sr-only">New task</DialogTitle>
        {open && (
          <>
            <SidebarNewSession defaultOpen onClose={close} onError={(message) => setError((current) => ({ id: (current?.id ?? 0) + 1, message }))} />
            <SidebarErrorLine error={error} onDismiss={() => setError(null)} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
