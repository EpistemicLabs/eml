// Settings › Agents: what stays the agent's beside its brain (host GET/PATCH /api/agents): its stored skill list, and
// a new agent. What its sessions run on, start with and may do is each space's (Settings › Spaces). A refusal says why
// in the host's words (a record from before version 2: the migration brings it up first).
import { useState, type ReactNode } from 'react';
import { Loader2, Plus } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Button } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { createAgent, updateAgent, type AgentInfo } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';

function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

const skillsList = (text: string): string[] => text.split(',').map((s) => s.trim()).filter(Boolean);

/** An agent's skill list: stored for it, while the skills in each subscription's folder reach every agent on it. */
export function AgentSkillsSection({ agent, onChanged }: { agent: AgentInfo; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listed = Array.isArray(agent.skills) ? agent.skills : null;
  const [chosen, setChosen] = useState(listed !== null);
  const [draft, setDraft] = useState(listed?.join(', ') ?? '');

  if (!agent.ownRuntime) return <Problem>{agent.problem ?? 'This agent needs its own runtime before it can start sessions.'}</Problem>;

  const save = async (skills: 'all' | string[]) => {
    setBusy(true);
    setError(null);
    const answer = await updateAgent(agent.id, { skills });
    setBusy(false);
    if ('error' in answer) { setError(answer.error); return; }
    await onChanged();
  };

  return (
    <SettingsSection title="Skills">
      <SettingsCard divided>
        {agent.problem && <Problem>{agent.problem}</Problem>}
        <SettingsRow label="Skills" description={chosen ? 'Only the skills named here, separated by commas.' : 'Every skill of the Claude Code subscription its space runs on.'}>
          <div className="flex flex-wrap items-center gap-2">
            <SettingsSegmented
              value={chosen ? 'chosen' : 'all'}
              options={[{ value: 'all', label: 'All' }, { value: 'chosen', label: 'Chosen' }]}
              onChange={(mode) => { setChosen(mode === 'chosen'); if (mode === 'all' && agent.skills !== 'all') void save('all'); }}
              ariaLabel={`Skills of ${agent.name}: all or chosen`}
              disabled={busy}
            />
            {chosen && (
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void save(skillsList(draft)); }}>
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="review, deploy"
                  aria-label={`Skills of ${agent.name}`}
                  spellCheck={false}
                  disabled={busy}
                  className={cn(SETTINGS_INPUT_CLASS, 'w-48 max-md:w-auto max-md:flex-1')}
                />
                <Button size="sm" variant="outline" type="submit" disabled={busy} aria-label="Save skills">Save</Button>
              </form>
            )}
          </div>
        </SettingsRow>
        {error && <Problem>{error}</Problem>}
      </SettingsCard>
    </SettingsSection>
  );
}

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
