// The input next to an open task without a session: sending starts one of the space's agent with the text, the open
// asks and the task's journal, and sets no agent or mode. The text stays until the host has it: a refusal keeps it, and so
// does closing the panel or a session that appears meanwhile.
import { useEffect, useState } from 'react';

import { readDraft, writeDraft } from '@/components/chat/chat-store';
import { useCompactLayout } from '@/hooks/useCompactLayout';
import { newOpId } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FIELD, PRIMARY } from '@/shared/view/ui';

import { sendsOnEnter } from './ContinueComposer';

/** Unsent texts by task, as long as the page is open, each with its operation: sent again it is said once. */
const drafts = new Map<string, { text: string; opId: string }>();

/** A text written while the task had no session goes into the chat of the one it has now, unless that holds a text. */
export function passDraft(taskId: string, sessionId: string): void {
  const draft = drafts.get(taskId);
  // Being sent: that session got it as its first message.
  if (!draft || sending.has(draft.opId)) return;
  if (readDraft(sessionId)) return;
  writeDraft(sessionId, draft.text);
  drafts.delete(taskId);
}
const sending = new Set<string>();
const settled = new Set<() => void>();

export function MessageBox({ taskId, placeholder, onSend }: {
  taskId: string;
  placeholder: string;
  /** True once the host has it. The same opId again says the same thing once. */
  onSend: (text: string, opId: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(() => drafts.get(taskId)?.text ?? '');
  const [busy, setBusy] = useState(() => sending.has(drafts.get(taskId)?.opId ?? ''));
  const compact = useCompactLayout();
  const write = (text: string) => {
    if (text) drafts.set(taskId, { text, opId: newOpId() }); else drafts.delete(taskId);
    setDraft(text);
  };
  // Sent from a box that was closed meanwhile: this one is free once that is over.
  useEffect(() => {
    const over = () => { setBusy(false); setDraft(drafts.get(taskId)?.text ?? ''); };
    settled.add(over);
    return () => { settled.delete(over); };
  }, [taskId]);
  const send = async () => {
    const kept = drafts.get(taskId);
    if (!kept?.text.trim() || sending.has(kept.opId)) return;
    sending.add(kept.opId);
    setBusy(true);
    try {
      const ok = await onSend(kept.text.trim(), kept.opId);
      if (ok && drafts.get(taskId)?.opId === kept.opId) drafts.delete(taskId);
    } finally {
      sending.delete(kept.opId);
      for (const over of [...settled]) over();
    }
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
