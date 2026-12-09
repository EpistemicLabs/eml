// Settings › Agents: what an agent runs with in its own environment (host GET/PATCH /api/agents): per CLI what its
// sessions run on (a Claude Code subscription or its own sign-in, its own Codex sign-in, a Qwen Code API), the CLI its
// new sessions start with, whether they ask before risky actions, Codex's network in the sandbox and reasoning effort,
// Chrome and its skills; a new agent
// of the agents into their own environments. A warning shows only when the CLI it starts with can't run for it. A
// refusal says why in the host's words (a record from before version 2: the migration brings it up first).
import { useState, type ReactNode } from 'react';
import { AlertTriangle, Loader2, Plus } from 'lucide-react';

import { CLI_NAMES, useSubscriptions, type SubscriptionCli } from '@/lib/subscriptions';
import { cn } from '@/lib/utils';
import { useSpaces } from '@/stores/useSpaceStore';
import { Button, Select, Switch } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { createAgent, updateAgent, type AgentChange, type AgentInfo } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';

const CLIS: SubscriptionCli[] = ['claude', 'codex', 'qwen'];
function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** The warning mark: an agent whose sessions can't start. */
export function CantStartMark({ label }: { label?: string }) {
  return (
    <AlertTriangle
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      className="size-3 flex-shrink-0 text-warn-ink"
    />
  );
}

// Codex's own effort ids (host domain/agent-runtime.ts CodexChoices); a model that does not take the chosen one runs
// with its default, and a chat session can choose its own next to the model.
const EFFORTS: ReadonlyArray<{ value: string; label: string; description: string }> = [
  { value: 'default', label: 'Default', description: 'Each model thinks as hard as it does by default.' },
  { value: 'low', label: 'Low', description: 'Fast answers with lighter reasoning.' },
  { value: 'medium', label: 'Medium', description: 'Balances speed and depth for everyday tasks.' },
  { value: 'high', label: 'High', description: 'More depth for complex problems; slower and uses more of your limits.' },
  { value: 'xhigh', label: 'Extra high', description: 'The most depth most models offer; slowest, and uses the most of your limits.' },
];

const skillsList = (text: string): string[] => text.split(',').map((s) => s.trim()).filter(Boolean);

type Where = 'how' | 'tools';

/** The subscriptions of the agent’s spaces and the settings that belong to the agent itself. */
export function AgentRuntimeSection({ agent, onChanged }: { agent: AgentInfo; onChanged: () => Promise<void> }) {
  const { data: subs } = useSubscriptions();
  const spaces = useSpaces().filter((space) => space.agent === agent.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ where: Where; text: string } | null>(null);
  const listed = Array.isArray(agent.skills) ? agent.skills : null;
  const [chosen, setChosen] = useState(listed !== null);
  const [skillsDraft, setSkillsDraft] = useState(listed?.join(', ') ?? '');

  if (!agent.ownRuntime) return <Problem>{agent.problem ?? 'This agent needs its own runtime before it can start sessions.'}</Problem>;

  const change = async (where: Where, next: AgentChange) => {
    setBusy(true);
    setError(null);
    const answer = await updateAgent(agent.id, next);
    setBusy(false);
    if ('error' in answer) { setError({ where, text: answer.error }); return; }
    await onChanged();
  };
  const errorIn = (where: Where) => (error?.where === where ? <Problem>{error.text}</Problem> : null);

  const pickSkills = (mode: 'all' | 'chosen') => {
    setChosen(mode === 'chosen');
    if (mode === 'all' && agent.skills !== 'all') void change('tools', { skills: 'all' });
  };

  return (
    <>
      <SettingsSection title="Runs on" description="Manage subscriptions in Settings › Spaces.">
        <SettingsCard divided>
          {agent.problem && <Problem>{agent.problem}</Problem>}
          {spaces.map((space) => {
            const names = CLIS.flatMap((cli) => {
              const id = space.use?.[cli];
              const subscription = subs?.find((item) => item.id === id);
              return subscription ? [`${CLI_NAMES[cli]} · ${subscription.name}`] : [];
            });
            return <SettingsRow key={space.id} label={space.name} description={names.join(', ') || 'No subscription selected'} />;
          })}
          {!spaces.length && <SettingsRow label="No spaces assigned" />}
        </SettingsCard>
      </SettingsSection>

      <HowItWorks
        agent={agent}
        busy={busy}
        onChange={(next) => void change('how', next)}
        codex={{ ...(agent.codex ?? { sandboxNetwork: false, reasoningEffort: 'default' }), set: (patch) => void change('how', { codex: patch }) }}
        error={errorIn('how')}
      />

      <SettingsSection title="Tools">
        <SettingsCard divided>
          <SettingsRow label="Chrome" description={`${agent.chrome ? 'Its sessions can use your Chrome browser.' : "Its sessions can't use your Chrome browser."} Only in spaces that run on a browser sign-in.`} inline>
            <Switch checked={agent.chrome === true} disabled={busy} onChange={(on) => void change('tools', { chrome: on })} ariaLabel={`Chrome for ${agent.name}`} />
          </SettingsRow>
          <SettingsRow label="Skills" description={chosen ? 'Only the skills named here, separated by commas.' : 'Every skill in its folder.'}>
            <div className="flex flex-wrap items-center gap-2">
              <SettingsSegmented
                value={chosen ? 'chosen' : 'all'}
                options={[{ value: 'all', label: 'All' }, { value: 'chosen', label: 'Chosen' }]}
                onChange={pickSkills}
                ariaLabel={`Skills of ${agent.name}: all or chosen`}
                disabled={busy}
              />
              {chosen && (
                <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void change('tools', { skills: skillsList(skillsDraft) }); }}>
                  <input
                    value={skillsDraft}
                    onChange={(e) => setSkillsDraft(e.target.value)}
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
          {errorIn('tools')}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

type CodexSettings = { sandboxNetwork: boolean; reasoningEffort: string; set: (patch: { sandboxNetwork?: boolean; reasoningEffort?: string }) => void };

/**
 * How an agent works: the CLI its new sessions start with, whether they ask before risky actions, and Codex's network
 * in the sandbox and reasoning effort. `note`: what the choices hold for (an agent without its own environment).
 */
function HowItWorks({ agent, busy, onChange, codex, error, note }: {
  agent: AgentInfo; busy: boolean; onChange: (next: AgentChange) => void; codex: CodexSettings; error?: ReactNode; note?: string;
}) {
  const effort = EFFORTS.find((option) => option.value === codex.reasoningEffort) ?? EFFORTS[0];
  return (
    <SettingsSection title="How it works" description={note}>
      <SettingsCard divided>
        <SettingsRow label="Starts with" description={`The CLI ${agent.name}'s new sessions use. A running session keeps its CLI.`}>
          <SettingsSegmented
            value={agent.start ?? 'claude'}
            options={CLIS.map((cli) => ({ value: cli, label: CLI_NAMES[cli] }))}
            onChange={(start) => onChange({ start })}
            ariaLabel="Starts with"
            disabled={busy}
          />
        </SettingsRow>
        <SettingsRow
          inline
          label="Ask before risky actions"
          description={`${agent.ask !== false
            ? 'On (recommended): its sessions do what is judged safe and ask before risky actions.'
            : 'Off: its sessions act without asking. Only for an agent you trust with everything it can reach.'} Sessions started by another session always ask.`}
        >
          <Switch checked={agent.ask !== false} disabled={busy} onChange={(on) => onChange({ ask: on })} ariaLabel={`Ask before risky actions for ${agent.name}`} />
        </SettingsRow>
        <div className="pt-2.5 text-ui font-medium text-muted-foreground">Codex</div>
        <SettingsRow
          inline
          label="Network in the sandbox"
          description={codex.sandboxNetwork
            ? 'On: commands in Codex\'s sandbox can reach the network (package installs, git push, any other host) without asking.'
            : 'Off: commands in Codex\'s sandbox have no network; one that needs it asks first.'}
        >
          <Switch checked={codex.sandboxNetwork} disabled={busy} onChange={(on) => codex.set({ sandboxNetwork: on })} ariaLabel={`Network in the Codex sandbox for ${agent.name}`} />
        </SettingsRow>
        <SettingsRow label="Reasoning effort" description={`${effort.description} What a chat session starts with; it can choose its own next to the model.`}>
          <Select
            aria-label={`Codex reasoning effort for ${agent.name}`}
            value={effort.value}
            disabled={busy}
            onChange={(e) => codex.set({ reasoningEffort: e.target.value })}
            className={cn(SETTINGS_INPUT_CLASS, 'w-auto max-w-full')}
          >
            {EFFORTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </SettingsRow>
        {error}
      </SettingsCard>
    </SettingsSection>
  );
}

/** A new agent with its own environment and brain, on the usual subscriptions (the host picks them). */
export function NewAgent({ onCreated }: { onCreated: (id: string) => Promise<void> }) {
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
    <SettingsSection title="Add">
      <SettingsCard>
        <SettingsRow
          label="New agent"
          description={error
            ? <span role="alert" className="text-stopped-ink">{error}</span>
            : 'An agent with its own brain and tools. Choose subscriptions in the spaces where it works.'}
        >
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name"
              aria-label="Name of the new agent"
              maxLength={60}
              disabled={busy}
              className={cn(SETTINGS_INPUT_CLASS, 'w-40 max-md:w-auto max-md:flex-1')}
            />
            <Button size="sm" variant="outline" type="submit" disabled={busy || !name.trim()}>
              {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
              Create
            </Button>
          </form>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
