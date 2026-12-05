// Invite a friend: the account's invite link with Copy, the link sent by email,
// how many may still join, and who joined through it. A place is used only when someone joins; with none left the
// link no longer works and the dialog says so instead of offering it.
import { useEffect, useRef, useState } from 'react';

import { sendInvite, useReferral, type Referral } from '@/lib/referral';
import { newOpId, whenDay } from '@/lib/task-board';
import { useTimeZone } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { BUTTON, Dialog, DialogContent, DialogTitle, FIELD, LABEL, PRIMARY } from '@/shared/view/ui';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Copies `text`: the clipboard, else the selected field and the browser's copy command (a page without clipboard access). */
async function copyText(text: string, field: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (!field) return false;
    field.focus();
    field.select();
    try { return document.execCommand('copy'); } catch { return false; }
  }
}

export function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: referral, isPending, refetch } = useReferral();
  // Fresh each time it opens: who joined, and how many are left.
  useEffect(() => { if (open) void refetch(); }, [open, refetch]);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent aria-labelledby="invite-title" className="glass-thick flex max-h-full w-full max-w-dialog flex-col overflow-y-auto rounded-3xl shadow-modal">
        <DialogTitle className="sr-only">Invite a friend</DialogTitle>
        <header className="flex items-start gap-2.5 px-5 pt-4">
          <h3 id="invite-title" className="m-0 flex-1 text-title font-semibold">Invite a friend</h3>
          <button type="button" onClick={onClose} aria-label="Close" className={cn(BUTTON, 'min-h-(--target-min) px-2')}>×</button>
        </header>
        {open && (referral
          ? <InviteBody referral={referral} onSent={() => void refetch()} />
          : <p className="m-0 px-5 pt-1 pb-5 text-body text-muted-foreground">{isPending ? 'Loading…' : 'Your invites cannot be read right now. Sign in under Settings › Account, or try again later.'}</p>)}
      </DialogContent>
    </Dialog>
  );
}

function InviteBody({ referral, onSent }: { referral: Referral; onSent: () => void }) {
  const { zone } = useTimeZone();
  const linkField = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ ok: boolean; text: string } | null>(null);
  // One op per address: Send again after a lost answer is the same send, another address a new one.
  const [op, setOp] = useState(() => ({ email: '', id: newOpId() }));
  const usedUp = referral.left <= 0;

  const copy = async () => setCopied((await copyText(referral.link, linkField.current)) ? 'yes' : 'no');

  const send = async () => {
    const to = email.trim();
    if (!EMAIL.test(to)) { setSent({ ok: false, text: 'That does not look like an email address.' }); return; }
    const opId = op.email === to ? op.id : newOpId();
    setOp({ email: to, id: opId });
    setSending(true);
    setSent(null);
    const answer = await sendInvite(to, opId);
    setSending(false);
    if (answer.ok) {
      setSent({ ok: true, text: `Sent to ${to}.` });
      setEmail('');
      onSent();
    } else setSent({ ok: false, text: answer.message });
  };

  return (
    <div className="flex flex-col gap-4 px-5 pt-1 pb-5">
      {usedUp ? (
        <p role="status" className="m-0 rounded-xl border border-border bg-card px-3 py-2.5 text-body">All {referral.quota} invites are used. Your link no longer works.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="invite-link" className={LABEL}>Your invite link</label>
            <div className="flex gap-2">
              <input id="invite-link" ref={linkField} readOnly value={referral.link} onFocus={(e) => e.currentTarget.select()} className={cn(FIELD, 'font-code text-ui')} />
              <button type="button" onClick={() => void copy()} className={cn(BUTTON, 'shrink-0')}>{copied === 'yes' ? 'Copied' : 'Copy'}</button>
            </div>
            {copied === 'no' && <span role="status" className="text-caption text-muted-foreground">Copying did not work here: the link is selected, copy it with your keyboard.</span>}
          </div>
          <form noValidate className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <label htmlFor="invite-email" className={LABEL}>Send by email</label>
            <div className="flex gap-2">
              <input id="invite-email" type="email" autoComplete="off" placeholder="friend@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className={FIELD} />
              <button type="submit" disabled={sending || !email.trim()} className={cn(PRIMARY, 'shrink-0')}>{sending ? 'Sending…' : 'Send'}</button>
            </div>
            {sent && <span role={sent.ok ? 'status' : 'alert'} className={cn('text-caption', sent.ok ? 'text-muted-foreground' : 'text-stopped-ink')}>{sent.text}</span>}
          </form>
          <p className="m-0 text-ui text-muted-foreground">{referral.left} of {referral.quota} left. A slot is used when someone joins.</p>
        </>
      )}
      <section aria-labelledby="invite-joined" className="flex flex-col gap-1.5">
        <h4 id="invite-joined" className={cn(LABEL, 'm-0')}>Joined through your link</h4>
        {referral.joined.length === 0 ? (
          <span className="text-ui text-muted-foreground">Nobody yet.</span>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {referral.joined.map((j) => (
              <li key={j.email} className="flex items-baseline gap-2 text-body">
                <span className="min-w-0 flex-1 truncate">{j.email}</span>
                <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{whenDay(j.joined_at, Date.now(), zone)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
