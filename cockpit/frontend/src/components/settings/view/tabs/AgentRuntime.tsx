// Settings › Agents: a new agent (host POST /api/agents). What its sessions run on, start with and may do is each
// space's (Settings › Spaces), and so are its skills (Settings › Skills). A refusal says why in the host's words.
import { useState, type ReactNode } from 'react';
import { Loader2, Plus } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Button } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { createAgent } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';

/**
 * A new agent with its own brain, under the agents' tabs (opened by "New agent" at their right): its name, Create and
 * Cancel; a taken name is said under it. Its spaces give it what it runs on.
 */
export function NewAgentForm({ onCreated, onCancel, spacesLink }: { onCreated: (id: string) => Promise<void>; onCancel: () => void; spacesLink: ReactNode }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    const answer = await createAgent(trimmed);
    setBusy(false);
    if ('error' in answer) { setError(answer.error); return; }
    setName('');
    await onCreated(answer.agent.id);
  };

  return (
    <SettingsCard className="px-3">
      <SettingsRow
        label="New agent"
        description={<>An agent with its own brain: persona, rules, learnings and people. Give it a space under {spacesLink}; its sessions run on that space's subscriptions.</>}
      />
      <form className="flex flex-wrap items-center gap-2 pb-2.5" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          placeholder="Name"
          aria-label="Name of the new agent"
          maxLength={60}
          autoFocus
          disabled={busy}
          className={cn(SETTINGS_INPUT_CLASS, 'w-52 max-md:w-auto max-md:flex-1')}
        />
        <Button size="sm" type="submit" disabled={busy || !name.trim()}>
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
          Create
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </form>
      {error && <p role="alert" className="pb-2.5 text-ui leading-4.5 text-stopped-ink">{error}</p>}
    </SettingsCard>
  );
}
