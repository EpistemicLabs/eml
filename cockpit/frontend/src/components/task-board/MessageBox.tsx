// The input next to an open task without a session: sending starts one of the space's agent with the text, the open
// asks and the task's journal, and sets no delegate. The text stays until the host has it: a refusal keeps it, and so
// does closing the panel or a session that appears meanwhile.
import { useRef, useState } from 'react';

import { useCompactLayout } from '@/hooks/useCompactLayout';
import { newOpId } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FIELD, PRIMARY } from '@/shared/view/ui';

import { sendsOnEnter } from './ContinueComposer';

/** Unsent texts by task, as long as the page is open. */
const drafts = new Map<string, string>();

export function MessageBox({ taskId, placeholder, onSend }: {
  taskId: string;
  placeholder: string;
  /** True once the host has it. The same opId again says the same thing once. */
  onSend: (text: string, opId: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(() => drafts.get(taskId) ?? '');
  const [busy, setBusy] = useState(false);
  const compact = useCompactLayout();
  // One operation per text: sending it again after a lost answer does not say it twice.
  const op = useRef(newOpId());
  const write = (text: string) => {
    op.current = newOpId();
    if (text) drafts.set(taskId, text); else drafts.delete(taskId);
    setDraft(text);
  };
  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    const ok = await onSend(text, op.current);
    setBusy(false);
    if (ok) write('');
  };
  return (
    <div role="group" aria-label="Write to the task" className="flex shrink-0 flex-col gap-2 border-t border-border p-3">
      {/* Read only while it is sent: what is typed then would be lost with the text. */}
      <textarea aria-label={placeholder} placeholder={placeholder} value={draft} rows={2} readOnly={busy} onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => { if (!sendsOnEnter(e, compact)) return; e.preventDefault(); void send(); }}
        className={cn(FIELD, 'resize-y py-2')} />
      <button type="button" className={cn(PRIMARY, 'self-end')} aria-keyshortcuts="Enter" disabled={!draft.trim() || busy} onClick={() => void send()}>Send</button>
    </div>
  );
}
