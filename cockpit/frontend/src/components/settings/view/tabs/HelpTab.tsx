// Settings › Help: ask the makers of EML for help without a chat. The text goes, with the versions when the user
// keeps them, to the account service as feedback (POST /api/account/feedback → /v1/feedback), the way a session's
// report and "Do you like EML?" go.
import { useState } from 'react';

import { sendHelp } from '@/lib/referral';
import { newOpId } from '@/lib/task-board';
import { PRIMARY, Textarea } from '@/shared/view/ui';
import SettingsSection from '../SettingsSection';
import { useVersions, versionLines } from './AboutTab';

type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'failed'; message: string };

export default function HelpTab() {
  const { versions } = useVersions();
  const [text, setText] = useState('');
  const [withVersions, setWithVersions] = useState(true);
  // One id per request: sending again after a lost answer is the same request.
  const [opId, setOpId] = useState(newOpId);
  const [state, setState] = useState<State>({ kind: 'idle' });

  const send = async () => {
    setState({ kind: 'sending' });
    const sent = await sendHelp(text.trim(), withVersions && versions.length > 0 ? versionLines(versions) : null, opId);
    if (sent.ok) {
      setState({ kind: 'sent' });
      setText('');
      setOpId(newOpId());
    } else {
      setState({ kind: 'failed', message: sent.message });
    }
  };

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection title="Ask for help" description="Stuck, or something does not work as you expect? Write what you tried and what happened. It goes to the makers of EML, and we answer by e-mail to the address of your EML account.">
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (text.trim() && state.kind !== 'sending') void send(); }}>
          <Textarea aria-label="Your question" rows={6} value={text} maxLength={20000}
            onChange={(event) => { setText(event.target.value); if (state.kind !== 'sending') setState({ kind: 'idle' }); }}
            placeholder="What do you need help with?" />
          <label className="flex items-center gap-2 text-ui text-muted-foreground">
            <input type="checkbox" checked={withVersions} onChange={(event) => setWithVersions(event.target.checked)} />
            Add the versions of the cockpit and its agent CLIs
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" className={PRIMARY} disabled={!text.trim() || state.kind === 'sending'}>
              {state.kind === 'sending' ? 'Sending…' : 'Send'}
            </button>
            {state.kind === 'sent' && <p role="status" className="m-0 text-ui text-muted-foreground">Sent. We answer by e-mail to the address of your EML account.</p>}
            {state.kind === 'failed' && <p role="alert" className="m-0 text-ui text-stopped-ink">{state.message}</p>}
          </div>
        </form>
      </SettingsSection>
    </div>
  );
}
