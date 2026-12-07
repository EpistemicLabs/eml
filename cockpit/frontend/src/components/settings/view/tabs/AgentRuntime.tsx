// Settings › Agents: what an agent runs with in its own environment (host GET/PATCH /api/agents): the login it runs
// on in every space, its sign-in per agent CLI in its own folders, Chrome and its skills; a new agent; undoing the
// move of the agents into their own environments. A refusal says why in the host's words (a record from before
// version 2: the migration brings it up first).
import { useState } from 'react';
import { Loader2, Plus } from 'lucide-react';

import AgentSignIn from '@/components/sign-in/AgentSignIn';
import { useLogins } from '@/lib/logins';
import { cliLabel, useRuntimeMigration, useUndoMigration } from '@/lib/runtime-migration';
import { cn } from '@/lib/utils';
import { Button, Switch } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { createAgent, showModelsInSettings, updateAgent, type AgentInfo, type AgentSkills } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import { LoginSelect } from './SpaceLogin';

/** The CLIs this page can sign in without a terminal. */
const SIGNS_IN_HERE = new Set(['claude', 'codex']);

function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** "<host>, model <model>": where the endpoint is, without its scheme and path. */
function endpointLine(endpoint: AgentInfo['qwenEndpoint']): string {
  if (!endpoint) return 'No endpoint set';
  let where = endpoint.baseUrl;
  try { where = new URL(endpoint.baseUrl).host || where; } catch { /* not a URL: shown as stored */ }
  return `${where}, model ${endpoint.model}`;
}

const skillsList = (text: string): string[] => text.split(',').map((s) => s.trim()).filter(Boolean);

/** One agent's login, sign-ins, Chrome and skills; read-only words for an agent not moved yet. Keyed by the agent. */
export function AgentRuntimeSection({ agent, onChanged, onOpenModels }: { agent: AgentInfo; onChanged: () => Promise<void>; onOpenModels?: () => void }) {
  const { data: loginList } = useLogins();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listed = Array.isArray(agent.skills) ? agent.skills : null;
  const [chosen, setChosen] = useState(listed !== null);
  const [skillsDraft, setSkillsDraft] = useState(listed?.join(', ') ?? '');

  if (!agent.ownRuntime) {
    return (
      <SettingsSection title="Login and tools">
        <SettingsCard>
          <SettingsRow
            label="Login"
            description={`${agent.name} uses the login of the space it works in until it moves to its own environment.`}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const change = async (next: { login?: string; chrome?: boolean; skills?: AgentSkills }) => {
    setBusy(true);
    setError(null);
    const answer = await updateAgent(agent.id, next);
    setBusy(false);
    if ('error' in answer) { setError(answer.error); return; }
    await onChanged();
  };

  const pickSkills = (mode: 'all' | 'chosen') => {
    setChosen(mode === 'chosen');
    if (mode === 'all' && agent.skills !== 'all') void change({ skills: 'all' });
  };

  const logins = loginList?.logins ?? [];
  const signedIn = Object.entries(agent.signedIn ?? {});
  const agentLogin = agent.login ?? null;

  return (
    <SettingsSection title="Login and tools" description={`What ${agent.name} runs with in every space it works in. Running sessions keep what they started with.`}>
      <SettingsCard divided>
        {agent.problem && <Problem>Its sessions can't start: {agent.problem}</Problem>}
        <SettingsRow label="Login" description="The subscription its sessions run on." inline>
          {logins.length > 0 && (
            <LoginSelect logins={logins} value={agent.login ?? ''} onChange={(login) => void change({ login })} label={`Login of ${agent.name}`} disabled={busy} />
          )}
        </SettingsRow>
        {signedIn.map(([cli, signed]) => cli === 'qwen' ? (
          // Qwen Code has no account to sign in to: its endpoint on the agent's login is its sign-in, set in Settings › Models.
          <SettingsRow key={cli} label={cliLabel(cli)} description={endpointLine(agent.qwenEndpoint ?? null)}>
            {agentLogin && onOpenModels && (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${agent.qwenEndpoint ? 'Change' : 'Set up'} ${cliLabel(cli)} for ${agent.name}`}
                onClick={() => { showModelsInSettings({ provider: 'qwen', login: agentLogin }); onOpenModels(); }}
              >
                {agent.qwenEndpoint ? 'Change' : 'Set up'}
              </Button>
            )}
          </SettingsRow>
        ) : (
          <SettingsRow key={cli} label={cliLabel(cli)} description={signed ? 'Signed in' : 'Not signed in'}>
            {!signed && SIGNS_IN_HERE.has(cli) && (
              <AgentSignIn provider={cli as 'claude' | 'codex'} label={`Sign in to ${cliLabel(cli)}`} agent={agent.id} quiet disabled={busy} onDone={() => void onChanged()} />
            )}
          </SettingsRow>
        ))}
        <SettingsRow label="Chrome" description="Its sessions can use your Chrome browser." inline>
          <Switch checked={agent.chrome === true} disabled={busy} onChange={(on) => void change({ chrome: on })} ariaLabel={`Chrome for ${agent.name}`} />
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
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void change({ skills: skillsList(skillsDraft) }); }}>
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
        {error && <Problem>{error}</Problem>}
      </SettingsCard>
    </SettingsSection>
  );
}

/** A new agent with its own environment and brain, on the login picked (the default first). */
export function NewAgent({ onCreated }: { onCreated: (id: string) => Promise<void> }) {
  const { data: loginList } = useLogins();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logins = loginList?.logins ?? [];
  const login = (logins.find((l) => l.id === picked) ?? logins.find((l) => l.default) ?? logins[0])?.id;

  const add = async () => {
    const trimmed = name.trim();
    if (!trimmed || !login) return;
    setBusy(true);
    setError(null);
    const answer = await createAgent(trimmed, login);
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
          description={error ? <span role="alert" className="text-stopped-ink">{error}</span> : 'With its own environment and brain. It signs in on its own; spaces pick it when they are created or moved.'}
        >
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            {logins.length > 1 && login && <LoginSelect logins={logins} value={login} onChange={setPicked} label="Login for the new agent" disabled={busy} />}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name"
              aria-label="Name of the new agent"
              maxLength={60}
              disabled={busy}
              className={cn(SETTINGS_INPUT_CLASS, 'w-40 max-md:w-auto max-md:flex-1')}
            />
            <Button size="sm" variant="outline" type="submit" disabled={busy || !name.trim() || !login}>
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
