// Settings › Agents: what an agent runs with in its own environment (host GET/PATCH /api/agents): per CLI what its
// sessions run on (a Claude Code subscription or its own sign-in, its own Codex sign-in, a Qwen Code API), the CLI its
// new sessions start with, whether they ask before risky actions, Codex's network in the sandbox and reasoning effort,
// Chrome and its skills; a new agent; undoing the move
// of the agents into their own environments. A warning shows only when the CLI it starts with can't run for it. A
// refusal says why in the host's words (a record from before version 2: the migration brings it up first).
import { useState, type ReactNode } from 'react';
import { AlertTriangle, Loader2, Plus } from 'lucide-react';

import AgentSignIn from '@/components/sign-in/AgentSignIn';
import { useRuntimeMigration, useUndoMigration } from '@/lib/runtime-migration';
import { useLoginProviders, useProviders, useSetLoginProviderSettings, useSetProviderSettings } from '@/lib/providers';
import { CLI_NAMES, endpointHost, planLine, planName, useSubscriptions, type SubscriptionCli } from '@/lib/subscriptions';
import { cn } from '@/lib/utils';
import { useSpaces } from '@/stores/useSpaceStore';
import { Button, LINK, Select, Switch } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { cantStart, createAgent, showAddInSettings, updateAgent, type AgentChange, type AgentInfo } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import QwenEndpointFields from './QwenEndpointFields';

const CLIS: SubscriptionCli[] = ['claude', 'codex', 'qwen'];
/** The picker's value that opens Subscriptions & APIs with the Add form, instead of picking. */
const ADD = '__add';
/** What a CLI the agent can't run yet needs, in the words of the screens. */
const NEEDS: Record<SubscriptionCli, string> = { claude: 'needs a subscription', codex: 'needs a sign-in', qwen: 'needs an API' };
/** A Claude Code subscription signed in once (`claude setup-token`) or an API brings no claude.ai connectors; an own sign-in does. */
const NO_CONNECTORS = 'Runs without your claude.ai connectors (Slack, Google Drive and others). An agent gets them with its own sign-in.';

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

/**
 * What the agent must do before its sessions can start: pick a subscription or an API, or sign in to Codex, or to
 * Claude Code when it runs on its own sign-in there.
 */
function cantStartText(agent: AgentInfo): string {
  const cli = agent.start ?? 'claude';
  const ownClaude = cli === 'claude' && agent.use?.claude === 'own' && agent.signedIn?.claude !== true;
  const ownCodex = cli === 'codex' && agent.use?.codex === 'own';
  const fix = ownCodex ? 'Sign it in to Codex below, or pick a Codex API.'
    : ownClaude ? 'Sign it in to Claude Code below.'
      : `Pick a ${CLI_NAMES[cli]} ${cli === 'claude' ? 'subscription' : 'API'} below.`;
  return `${agent.name} can't start sessions yet: its sessions start with ${CLI_NAMES[cli]}. ${fix}`;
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

type Where = 'use' | 'how' | 'tools';

/**
 * One agent's subscriptions, how it works and its tools; read-only words for an agent not moved yet. Keyed by the
 * agent. `onOpenSubscriptions` opens Settings › Subscriptions & APIs (with the Add form showAddInSettings names).
 */
export function AgentRuntimeSection({ agent, onChanged, onOpenSubscriptions }: { agent: AgentInfo; onChanged: () => Promise<void>; onOpenSubscriptions?: () => void }) {
  const { data: subs } = useSubscriptions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ where: Where; text: string } | null>(null);
  const listed = Array.isArray(agent.skills) ? agent.skills : null;
  const [chosen, setChosen] = useState(listed !== null);
  const [skillsDraft, setSkillsDraft] = useState(listed?.join(', ') ?? '');

  if (!agent.ownRuntime) return <SpaceRuntimeSection agent={agent} onChanged={onChanged} />;

  const change = async (where: Where, next: AgentChange) => {
    setBusy(true);
    setError(null);
    const answer = await updateAgent(agent.id, next);
    setBusy(false);
    if ('error' in answer) { setError({ where, text: answer.error }); return; }
    await onChanged();
  };
  const errorIn = (where: Where) => (error?.where === where ? <Problem>{error.text}</Problem> : null);

  const openAdd = (cli: 'claude' | 'codex' | 'qwen') => {
    showAddInSettings(cli);
    onOpenSubscriptions?.();
  };

  const pickSkills = (mode: 'all' | 'chosen') => {
    setChosen(mode === 'chosen');
    if (mode === 'all' && agent.skills !== 'all') void change('tools', { skills: 'all' });
  };

  const use = agent.use ?? { claude: null, codex: null, qwen: null };
  const stored = (cli: SubscriptionCli) => (subs ?? []).filter((s) => s.cli === cli && s.kind !== 'own');

  const codexSigned = agent.signedIn?.codex === true;
  const codexAccount = agent.accounts?.codex ?? null;
  const codexWho = planLine(planName('codex', codexAccount?.plan), codexAccount?.email);
  const codexLine = !codexSigned ? 'Not signed in' : codexWho ? `${codexWho} · signed in for ${agent.name} only` : `Signed in for ${agent.name} only`;
  const blocked = cantStart(agent);

  /**
   * A picker per CLI: none, its own sign-in (Claude Code and Codex, always offered), the stored subscriptions and APIs,
   * and Add.
   */
  const picker = (cli: SubscriptionCli) => {
    const list = stored(cli);
    const own = cli !== 'qwen';
    const ownAccount = cli === 'qwen' ? null : agent.accounts?.[cli] ?? null;
    const current = use[cli];
    const onToken = cli === 'claude' && list.some((sub) => sub.id === current && (sub.kind === 'token' || sub.kind === 'api'));
    const noun = cli === 'claude' ? 'subscription' : 'API';
    const addLabel = cli === 'claude' ? 'Add a subscription' : 'Add an API';
    const ownWho = ownAccount ? planLine(planName(cli, ownAccount.plan), ownAccount.email) : '';
    const ownLabel = ownWho ? `${ownWho} · its own sign-in` : 'Its own sign-in';
    const describe = onToken ? NO_CONNECTORS
      : cli === 'codex' && current === 'own' ? codexLine
        : current ? undefined : list.length || own ? 'None picked' : `No ${noun} added yet`;
    return (
      <SettingsRow key={cli} label={CLI_NAMES[cli]} description={describe} inline={list.length === 0 && !own}>
        {list.length > 0 || own ? (
          <Select
            aria-label={`${CLI_NAMES[cli]} ${noun} for ${agent.name}`}
            value={current ?? ''}
            disabled={busy || !subs}
            onChange={(e) => {
              if (e.target.value === ADD) { openAdd(cli); return; }
              void change('use', { use: { [cli]: e.target.value || null } });
            }}
            className={cn(SETTINGS_INPUT_CLASS, 'w-auto max-w-full')}
          >
            <option value="">None</option>
            {own && <option value="own">{ownLabel}</option>}
            {list.map((sub) => <option key={sub.id} value={sub.id}>{sub.name}</option>)}
            <option value={ADD}>{addLabel}…</option>
          </Select>
        ) : (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => openAdd(cli)}>{addLabel}</Button>
        )}
        {cli === 'claude' && current === 'own' && !agent.signedIn?.claude && (
          <AgentSignIn provider="claude" label="Sign in" agent={agent.id} quiet disabled={busy} onDone={() => void onChanged()} />
        )}
        {cli === 'codex' && current === 'own' && (
          <AgentSignIn provider="codex" label={codexSigned ? 'Sign in again' : 'Sign in'} agent={agent.id} quiet disabled={busy} onDone={() => void onChanged()} />
        )}
      </SettingsRow>
    );
  };

  return (
    <>
      <SettingsSection
        title="Subscriptions & APIs"
        description={
          <>
            What {agent.name}'s sessions run on, in every space it works in. Claude Code and Qwen Code come from{' '}
            {onOpenSubscriptions ? <button type="button" className={cn(LINK, 'min-h-0')} onClick={onOpenSubscriptions}>Subscriptions &amp; APIs</button> : 'Subscriptions & APIs'};
            Codex comes from there as an API, or signs in here, per agent.
          </>
        }
      >
        {blocked && (
          <p role="status" className="flex items-start gap-1.5 pb-2.5 text-ui leading-4.5 text-warn-ink">
            <span className="mt-0.75"><CantStartMark /></span>
            {cantStartText(agent)}
          </p>
        )}
        <SettingsCard divided>
          {agent.problem && !blocked && <Problem>Its sessions can't start: {agent.problem}</Problem>}
          {picker('claude')}
          {picker('codex')}
          {picker('qwen')}
          {errorIn('use')}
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
          <SettingsRow label="Chrome" description={agent.chrome ? 'Its sessions can use your Chrome browser.' : "Its sessions can't use your Chrome browser."} inline>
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
            options={CLIS.map((cli) => ({
              value: cli,
              label: agent.ready?.[cli] === false
                ? <>{CLI_NAMES[cli]}<span className="font-normal text-(--color-v2-faint)">{` · ${NEEDS[cli]}`}</span></>
                : CLI_NAMES[cli],
            }))}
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

/** The Qwen Code endpoint of a space's sign-ins: shown as model and host, changed inline (base URL, model, key). */
function SpaceQwen({ agentName, login }: { agentName: string; login: string }) {
  const { data } = useLoginProviders(login);
  const save = useSetLoginProviderSettings('qwen', login);
  const settings = data?.find((p) => p.id === 'qwen')?.settings ?? null;
  const baseUrl = typeof settings?.baseUrl === 'string' ? settings.baseUrl : '';
  const model = typeof settings?.model === 'string' ? settings.model : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ baseUrl: '', model: '', apiKey: '' });
  const line = planLine(model, endpointHost(baseUrl)) || 'No API set';
  const open = () => { save.reset(); setDraft({ baseUrl, model, apiKey: '' }); setEditing(true); };
  return (
    <div>
      <SettingsRow label="Qwen Code" description={line} inline>
        {!editing && (
          <Button variant="outline" size="sm" aria-label={`${baseUrl ? 'Change' : 'Set'} the Qwen Code API for ${agentName}`} onClick={open}>{baseUrl ? 'Change' : 'Set API'}</Button>
        )}
      </SettingsRow>
      {editing && (
        <form
          className="space-y-3 pb-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              { baseUrl: draft.baseUrl.trim(), model: draft.model.trim(), ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}) },
              { onSuccess: () => setEditing(false) },
            );
          }}
        >
          <QwenEndpointFields value={draft} onChange={setDraft} disabled={save.isPending} keyPlaceholder="Leave empty to keep the one set" />
          {save.isError && <Problem>{save.error.message}</Problem>}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={save.isPending || !draft.baseUrl.trim() || !draft.model.trim()}>Save</Button>
            <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** The sign-ins of the spaces an agent without its own environment works in: Claude Code and Codex, and Qwen Code's API. */
function SpaceSignIns({ agent, login }: { agent: AgentInfo; login: string }) {
  const { data, refetch } = useLoginProviders(login);
  const signedIn = (cli: 'claude' | 'codex') => data?.find((p) => p.id === cli)?.signedIn === true;
  const row = (cli: 'claude' | 'codex') => {
    const label = signedIn(cli) ? 'Sign in again' : 'Sign in';
    return (
      <SettingsRow key={cli} label={CLI_NAMES[cli]} description={!data ? '…' : signedIn(cli) ? 'Signed in' : 'Not signed in'} inline>
        <AgentSignIn provider={cli} label={label} ariaLabel={`${label} to ${CLI_NAMES[cli]} for ${agent.name}`} login={login} quiet onDone={() => void refetch()} />
      </SettingsRow>
    );
  };
  return (
    <>
      {row('claude')}
      {row('codex')}
      <SpaceQwen agentName={agent.name} login={login} />
    </>
  );
}

/**
 * An agent not yet in its own environment: it runs on the sign-ins of the spaces it works in, and on the cockpit-wide
 * start, ask and Codex settings, which hold for every such agent.
 */
function SpaceRuntimeSection({ agent, onChanged }: { agent: AgentInfo; onChanged: () => Promise<void> }) {
  const spaces = useSpaces();
  const { data: providers } = useProviders();
  const setCodex = useSetProviderSettings('codex');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = spaces.filter((space) => agent.spaces.some((s) => s.id === space.id) && space.login);
  const groups = [...new Map(mine.map((space) => [space.login!.id, mine.filter((s) => s.login!.id === space.login!.id).map((s) => s.name)])).entries()];
  const codexSettings = providers?.find((p) => p.id === 'codex')?.settings ?? null;
  const change = async (next: AgentChange) => {
    setBusy(true);
    setError(null);
    const answer = await updateAgent(agent.id, next);
    setBusy(false);
    if ('error' in answer) { setError(answer.error); return; }
    await onChanged();
  };
  return (
    <>
      <SettingsSection
        title="Subscriptions & APIs"
        description={`${agent.name} runs on the sign-ins of the spaces it works in, until it moves to its own environment.`}
      >
        <SettingsCard divided>
          {groups.length === 0 && <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">It works in no space yet.</div>}
          {groups.map(([login, names]) => (
            <div key={login}>
              {groups.length > 1 && <div className="pt-2.5 text-ui font-medium text-muted-foreground">In {names.join(', ')}</div>}
              <SpaceSignIns agent={agent} login={login} />
            </div>
          ))}
        </SettingsCard>
      </SettingsSection>

      <HowItWorks
        agent={agent}
        busy={busy || setCodex.isPending}
        onChange={(next) => void change(next)}
        codex={{
          sandboxNetwork: codexSettings?.sandboxNetwork === true,
          reasoningEffort: typeof codexSettings?.reasoningEffort === 'string' ? codexSettings.reasoningEffort : 'default',
          set: (patch) => setCodex.mutate(patch),
        }}
        note="Holds for every agent not yet in its own environment."
        error={error ? <Problem>{error}</Problem> : setCodex.isError ? <Problem>{setCodex.error.message}</Problem> : null}
      />
    </>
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
            : 'An agent with its own brain and tools. It runs on the subscriptions you pick for it; it starts on the usual ones.'}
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

/** Undoing the move of the agents into their own environments, once it happened; asks first. */
export function UndoMigration({ onUndone }: { onUndone: () => Promise<void> }) {
  const { data } = useRuntimeMigration();
  const undo = useUndoMigration();
  const [asking, setAsking] = useState(false);

  // A failed undo stays on screen with the host's words, whatever the migration reads as now.
  if (!data || (data.state !== 'applied' && data.state !== 'held' && !undo.isSuccess && !undo.isError)) return null;

  return (
    <SettingsSection title="Own environments">
      <SettingsCard divided>
        <SettingsRow
          label="Undo the move to own environments"
          description={undo.isSuccess ? 'The move was undone.' : 'Every agent moved to folders of its own with this update.'}
        >
          {!asking && !undo.isSuccess && <Button variant="outline" size="sm" onClick={() => setAsking(true)}>Undo the move</Button>}
        </SettingsRow>
        {asking && !undo.isSuccess && (
          <div className="space-y-3 py-2.5">
            <p className="text-ui leading-4.5 text-muted-foreground">
              Undo the move? All agents go back to the folders they used before; chats started since are kept.
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={undo.isPending}
                onClick={() => undo.mutate(undefined, { onSuccess: () => { setAsking(false); void onUndone(); } })}
              >
                {undo.isPending && <Loader2 aria-hidden className="animate-spin" />}
                Undo
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAsking(false)} disabled={undo.isPending}>Cancel</Button>
            </div>
          </div>
        )}
        {undo.isSuccess && undo.data.problems?.map((problem) => (
          <p key={problem} className="py-2.5 text-ui leading-4.5 text-muted-foreground">{problem}</p>
        ))}
        {undo.isError && <Problem>{undo.error.message}</Problem>}
      </SettingsCard>
    </SettingsSection>
  );
}
