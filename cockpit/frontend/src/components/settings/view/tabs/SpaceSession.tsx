// Settings › Spaces › a space: what it runs on per CLI and the CLI its new sessions start with (Runs on), what its
// sessions may do without asking (Permissions: Ask before risky actions, Chrome, Codex's network and reasoning effort),
// and its tools (EML Plugins). What it runs on is chosen in Subscriptions & APIs: "Sign in", "Change" and "Pick one"
// open that subscription's row or that CLI's group there; nothing is signed in here. The rest is the space's own
// (host PATCH /api/spaces/<id> { run }); a running session keeps what it started with.
import { useState, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';

import { CLI_NAMES, signInCheckOf, useBrowserSubscriptionSignIn, useSubscriptions, type Subscription, type SubscriptionCli } from '@/lib/subscriptions';
import { cn } from '@/lib/utils';
import { DEFAULT_SPACE_RUN, setSpaceRun, type SpaceInfo, type SpaceRunChange } from '@/stores/useSpaceStore';
import { Button, LINK, Select, Switch } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { showSubscriptionsAt } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import { useSettingsNav } from '../SettingsNav';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';

const CLIS: SubscriptionCli[] = ['claude', 'codex', 'qwen'];

// Codex's own effort ids (host domain/agent-runtime.ts CodexChoices); a model that does not take the chosen one runs
// with its default, and a chat session can choose its own next to the model.
const EFFORTS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'default', label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
];

function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** What a CLI without a subscription is called. */
const noneOf = (cli: SubscriptionCli) => (cli === 'qwen' ? 'Qwen Code API' : `${CLI_NAMES[cli]} subscription`);

/** How a subscription runs, after its name. */
function stateOf(sub: Subscription): string {
  if (sub.kind === 'signin') return 'signed in';
  if (sub.kind === 'token') return 'setup-token, without Chrome and claude.ai connectors';
  return 'API';
}

/** A browser sign-in a space runs on: its name and whether it is signed in on this computer, and Sign in or Change. */
function SignInRow({ cli, space, sub, open }: { cli: 'claude' | 'codex'; space: SpaceInfo; sub: Subscription; open: (subscription?: string) => void }) {
  const check = signInCheckOf(useBrowserSubscriptionSignIn(cli, sub.id));
  if (check === 'signed-out') {
    return (
      <SettingsRow
        label={CLI_NAMES[cli]}
        description={<span className="inline-flex items-center gap-1.5 text-warn-ink"><TriangleAlert aria-hidden className="size-3.5 flex-shrink-0" />{`${sub.name} · not signed in`}</span>}
        inline
      >
        <Button size="sm" aria-label={`Sign in to ${sub.name}`} onClick={() => open(sub.id)}>Sign in</Button>
      </SettingsRow>
    );
  }
  // The CLI could not say, or the check failed: not known, so no sign-in is asked for.
  const state = check === 'checking' ? 'checking sign-in…' : check === 'unknown' ? 'could not check sign-in' : 'signed in';
  return (
    <SettingsRow label={CLI_NAMES[cli]} description={`${sub.name} · ${state}`} inline>
      <button type="button" className={LINK} aria-label={`Change ${CLI_NAMES[cli]} subscription of ${space.name}`} onClick={() => open(sub.id)}>Change</button>
    </SettingsRow>
  );
}

/** One subscription per CLI, and the CLI new sessions start with; `status` first says what stops the space. */
export function SpaceRunsOn({ space, status }: { space: SpaceInfo; status?: ReactNode }) {
  const subscriptions = useSubscriptions();
  const nav = useSettingsNav();
  const run = space.run ?? DEFAULT_SPACE_RUN;
  const use = space.use ?? { claude: null, codex: null, qwen: null };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openAt = (cli: SubscriptionCli) => (subscription?: string) => {
    showSubscriptionsAt(subscription ? { cli, subscription } : { cli });
    nav?.('subscriptions');
  };
  const pickStart = async (start: SubscriptionCli) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await setSpaceRun(space, { start });
      if ('error' in answer) setError(answer.error);
    } finally {
      setBusy(false);
    }
  };

  const row = (cli: SubscriptionCli) => {
    const id = use[cli];
    const sub = id ? subscriptions.data?.find((item) => item.id === id) : undefined;
    if (id && !sub) {
      return <SettingsRow key={cli} label={CLI_NAMES[cli]} description={subscriptions.isPending ? '…' : 'Subscription unavailable'} inline />;
    }
    if (!sub) {
      const waits = run.start === cli;
      return (
        <SettingsRow
          key={cli}
          label={CLI_NAMES[cli]}
          description={waits
            ? <span className="text-warn-ink">{`${space.name} starts with ${CLI_NAMES[cli]}: nothing can start here.`}</span>
            : `No ${noneOf(cli)}. ${space.name} can't run ${CLI_NAMES[cli]} sessions.`}
          inline
        >
          {nav && <button type="button" className={LINK} aria-label={`Pick a ${noneOf(cli)} for ${space.name}`} onClick={() => openAt(cli)()}>Pick one</button>}
        </SettingsRow>
      );
    }
    if (sub.kind === 'signin' && cli !== 'qwen' && space.agent) return <SignInRow key={cli} cli={cli} space={space} sub={sub} open={openAt(cli)} />;
    return (
      <SettingsRow key={cli} label={CLI_NAMES[cli]} description={`${sub.name} · ${stateOf(sub)}`} inline>
        {nav && <button type="button" className={LINK} aria-label={`Change ${CLI_NAMES[cli]} subscription of ${space.name}`} onClick={() => openAt(cli)(sub.id)}>Change</button>}
      </SettingsRow>
    );
  };

  return (
    <SettingsSection title="Runs on" description="One subscription per CLI, chosen in Subscriptions & APIs. Chats stay when it changes.">
      <SettingsCard divided>
        {status && <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">{status}</div>}
        {CLIS.map(row)}
        <SettingsRow label="Starts with" description={`The CLI new sessions in ${space.name} use. A running session keeps its CLI.`}>
          <SettingsSegmented
            value={run.start}
            options={CLIS.map((cli) => ({ value: cli, label: CLI_NAMES[cli] }))}
            onChange={(start) => void pickStart(start)}
            ariaLabel={`Starts with in ${space.name}`}
            disabled={busy}
          />
        </SettingsRow>
        {subscriptions.isError && <Problem>Subscriptions could not be loaded.</Problem>}
        {error && <Problem>{error}</Problem>}
      </SettingsCard>
    </SettingsSection>
  );
}

/** What the space's sessions may do without asking. Unattended runs and sessions started by another keep their rules. */
export function SpacePermissions({ space }: { space: SpaceInfo }) {
  const run = space.run ?? DEFAULT_SPACE_RUN;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (next: SpaceRunChange) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await setSpaceRun(space, next);
      if ('error' in answer) setError(answer.error);
    } finally {
      setBusy(false);
    }
  };
  const effort = EFFORTS.find((option) => option.value === run.codex.reasoningEffort) ?? EFFORTS[0];

  return (
    <SettingsSection title="Permissions" description={`What sessions in ${space.name} may do without asking. Unattended runs keep their own rules.`}>
      <SettingsCard divided>
        <SettingsRow
          inline
          label="Ask before risky actions"
          description={`${run.ask
            ? 'On (recommended): sessions do what is judged safe and ask before risky actions.'
            : 'Off: sessions act without asking. Only for a space whose every folder, plugin and account you trust them with.'} Sessions started by another session always ask.`}
        >
          <Switch checked={run.ask} disabled={busy} onChange={(on) => void change({ ask: on })} ariaLabel={`Ask before risky actions in ${space.name}`} />
        </SettingsRow>
        <SettingsRow
          inline
          label="Chrome"
          description={`${run.chrome ? 'Sessions can use your Chrome browser and the accounts signed in there.' : "Sessions can't use your Chrome browser."} Only on a Claude Code browser sign-in.`}
        >
          <Switch checked={run.chrome} disabled={busy} onChange={(on) => void change({ chrome: on })} ariaLabel={`Chrome in ${space.name}`} />
        </SettingsRow>
        <div className="pt-2.5 text-ui font-medium text-muted-foreground">Codex</div>
        <SettingsRow
          inline
          label="Network in the sandbox"
          description={run.codex.sandboxNetwork
            ? 'On: commands in Codex\'s sandbox reach the network without asking.'
            : 'Off: a command in Codex\'s sandbox that needs the network asks first.'}
        >
          <Switch checked={run.codex.sandboxNetwork} disabled={busy} onChange={(on) => void change({ codex: { sandboxNetwork: on } })} ariaLabel={`Network in the Codex sandbox in ${space.name}`} />
        </SettingsRow>
        <SettingsRow label="Reasoning effort" description="What a Codex chat starts with; a chat can choose its own next to the model.">
          <Select
            aria-label={`Codex reasoning effort in ${space.name}`}
            value={effort.value}
            disabled={busy}
            onChange={(e) => void change({ codex: { reasoningEffort: e.target.value } })}
            className={cn(SETTINGS_INPUT_CLASS, 'w-auto max-w-full')}
          >
            {EFFORTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </SettingsRow>
        {error && <Problem>{error}</Problem>}
      </SettingsCard>
    </SettingsSection>
  );
}

/** The space's tools: its plugins, managed in EML Plugins. */
export function SpaceTools({ space }: { space: SpaceInfo }) {
  const nav = useSettingsNav();
  return (
    <SettingsSection title="Tools">
      <SettingsCard divided>
        <SettingsRow label="Plugins" description={`Views, services and MCP servers switched on for ${space.name}.`} inline>
          {nav && <button type="button" className={LINK} onClick={() => nav('plugins')}>Manage in EML Plugins</button>}
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
