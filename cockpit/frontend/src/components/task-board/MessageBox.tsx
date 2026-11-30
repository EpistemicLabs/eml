// The input next to an open task without a session: sending starts one of the space's agent with the text, the open
// asks and the task's journal, and sets no delegate. A text the host could not pass on stays in the box.
import { useState } from 'react';

import { useCompactLayout } from '@/hooks/useCompactLayout';
import { cn } from '@/lib/utils';
import { FIELD, PRIMARY } from '@/shared/view/ui';

export function MessageBox({ placeholder, onSend }: { placeholder: string; onSend: (text: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const compact = useCompactLayout();
  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    const ok = await onSend(text);
    setBusy(false);
    if (ok) setDraft('');
  };
  return (
    <div aria-label="Write to the task" className="flex shrink-0 flex-col gap-2 border-t border-border p-3">
      <textarea aria-label={placeholder} placeholder={placeholder} value={draft} rows={2} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.nativeEvent.isComposing || compact || e.key !== 'Enter' || e.shiftKey) return; e.preventDefault(); void send(); }}
        className={cn(FIELD, 'resize-y py-2')} />
      <button type="button" className={cn(PRIMARY, 'self-end')} disabled={!draft.trim() || busy} onClick={() => void send()}>Send</button>
    </div>
  );
}
