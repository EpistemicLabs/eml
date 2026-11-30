// Closing a task that has decisions or notes tied to it asks which of them stay valid. Everything is ticked: what the
// viewer does not untick is never lost. What was shown goes along, so one tied to it meanwhile is not closed unseen.
import { useEffect, useState } from 'react';

import { type BoardTask, fetchBound, type Keep, readable, type ReopenItem, taskName } from '@/lib/task-board';
import { BUTTON, Dialog, DialogContent, DialogTitle, PRIMARY } from '@/shared/view/ui';

export function KeepDialog({ task, onClose, onConfirm }: { task: BoardTask; onClose: () => void; onConfirm: (kept: Keep) => void }) {
  const [items, setItems] = useState<ReopenItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set());
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError(null);
    fetchBound(task, abort.signal).then(setItems).catch((err: Error) => { if (!abort.signal.aborted) setError(err.message); });
    return () => abort.abort();
  }, [task.id, task.spaceId, attempt]); // eslint-disable-line react-hooks/exhaustive-deps -- the task by its ids, not by each refresh of the board
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-labelledby="keep-title" className="glass-thick flex max-h-full w-full max-w-dialog flex-col gap-3 overflow-y-auto rounded-3xl p-5 shadow-modal">
        <DialogTitle className="sr-only">Which stay valid?</DialogTitle>
        <h3 id="keep-title" className="m-0 text-title font-semibold">Which stay valid?</h3>
        <p className="m-0 text-ui text-muted-foreground">These are tied to “{taskName(task)}”. Unticked ones close with the task.</p>
        {error && <p role="alert" className="m-0 text-ui">{error} <button type="button" className={BUTTON} onClick={() => setAttempt((n) => n + 1)}>Try again</button></p>}
        {!items && !error && <p className="m-0 text-ui text-muted-foreground">Loading…</p>}
        {items && (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {items.map((i) => (
              <li key={i.id}>
                <label className="flex min-h-(--target-min) items-center gap-2 text-body">
                  <input type="checkbox" checked={!dropped.has(i.id)} onChange={(e) => setDropped((prev) => { const next = new Set(prev); if (e.target.checked) next.delete(i.id); else next.add(i.id); return next; })} />
                  <span>{i.title ? readable(i.title) : i.id} <span className="text-caption text-muted-foreground">{i.type}</span></span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={BUTTON} onClick={onClose}>Cancel</button>
          <button type="button" className={PRIMARY} disabled={!items} onClick={() => items && onConfirm({ keep: items.map((i) => i.id).filter((id) => !dropped.has(id)), asked: items.map((i) => i.id) })}>Close task</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
