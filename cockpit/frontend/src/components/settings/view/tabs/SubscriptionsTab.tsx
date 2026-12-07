// Settings › Subscriptions & APIs: what the agents' sessions run on (host /api/subscriptions), one group per CLI, each
// subscription with the agents on it. Claude Code: subscriptions signed in once (a token from `claude setup-token`,
// which the host gets by driving that sign-in) and an agent's own sign-in, which "Use for more agents" turns into a
// shared one by signing in once more. Codex: an overview only, since a ChatGPT sign-in can't be shared between
// agents; each agent signs in on its own page in Agents. Qwen Code: APIs (endpoint, model, key). One no agent uses
// can be removed, after a confirm. Picking one per agent is Settings › Agents.
import { useState } from 'react';
import { Plus } from 'lucide-react';

import AgentSignIn from '@/components/sign-in/AgentSignIn';
import { cn } from '@/lib/utils';
import { subscriptionLine, useAddSubscription, useRemoveSubscription, useSubscriptions, type Subscription, type SubscriptionCli } from '@/lib/subscriptions';
import { AgentTile, Button, Input, LINK } from '@/shared/view/ui';
import { takeAddForSettings } from '../../hooks/useAgents';
import SettingsCard, { SettingsLoading } from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';

const QUIET = 'py-2.5 text-ui leading-4.5 text-(--color-v2-faint)';

function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** The agents on a subscription, each with its tile; or that none is. */
function AgentChips({ agents }: { agents: Subscription['agents'] }) {
  if (agents.length === 0) return <>No agent uses it.</>;
  return (
    <ul aria-label="Agents on it" className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
      {agents.map((agent) => (
        <li key={agent.id} className="flex items-center gap-1.5 text-ui text-muted-foreground"><AgentTile name={agent.name} />{agent.name}</li>
      ))}
    </ul>
  );
}

/** What a row is called: plan and who, and for an agent's own sign-in whose it is. */
function rowLabel(sub: Subscription): string {
  const line = subscriptionLine(sub);
  return sub.kind === 'own' && sub.cli === 'claude' && sub.agents.length === 1 ? `${line} · ${sub.agents[0].name}'s own sign-in` : line;
}

/** One subscription: its name, the agents on it, Remove when none is (confirmed first), "Use for more agents" for an own one. */
function SubscriptionRow({ sub, onUseForMore }: { sub: Subscription; onUseForMore?: () => void }) {
  const remove = useRemoveSubscription();
  const [asking, setAsking] = useState(false);
  const name = subscriptionLine(sub);
  return (
    <div>
      <SettingsRow label={rowLabel(sub)} description={<AgentChips agents={sub.agents} />} inline>
        {sub.removable && !asking && (
          <Button variant="ghost" size="sm" aria-label={`Remove ${name}`} onClick={() => { remove.reset(); setAsking(true); }}>Remove</Button>
        )}
        {onUseForMore && <Button variant="ghost" size="sm" onClick={onUseForMore}>Use for more agents</Button>}
      </SettingsRow>
      {asking && (
        <div className="space-y-3 pb-2.5">
          <p className="text-ui leading-4.5 text-muted-foreground">Remove {name}? To use it again, it has to be added again.</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={remove.isPending} onClick={() => remove.mutate(sub.id, { onSuccess: () => setAsking(false) })}>Remove</Button>
            <Button variant="ghost" size="sm" disabled={remove.isPending} onClick={() => setAsking(false)}>Cancel</Button>
          </div>
          {remove.isError && <Problem>{remove.error.message}</Problem>}
        </div>
      )}
    </div>
  );
}

/** Adding a Claude Code subscription: one sign-in in the browser, or a token pasted from `claude setup-token`. */
function AddClaude({ from, onClose }: { from: Subscription | null; onClose: () => void }) {
  const add = useAddSubscription();
  const [pasting, setPasting] = useState(false);
  const [token, setToken] = useState('');
  const lead = from
    ? `To share it, sign in once more with ${from.who ?? 'the same email'} in your browser. Every agent you put on it then uses it, without signing in again.`
    : 'You sign in once in your browser. Every agent you put on this subscription then uses it, without signing in again.';

  return (
    <div className="space-y-3 py-2.5">
      <div>
        <div className="text-body font-medium text-foreground">{from ? `Share ${subscriptionLine(from)}` : 'Add a Claude Code subscription'}</div>
        <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">{lead}</p>
      </div>
      {!pasting ? (
        <AgentSignIn provider="claude" path="/api/subscriptions/claude/sign-in" onDone={onClose} />
      ) : (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (token.trim()) add.mutate({ cli: 'claude', token: token.trim() }, { onSuccess: onClose }); }}>
          <p className="text-ui leading-4.5 text-muted-foreground">
            Run <code className="font-code text-ui text-foreground">claude setup-token</code> in a terminal, sign in, and paste the token it prints.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Token from claude setup-token"
              placeholder="sk-ant-oat…"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              disabled={add.isPending}
              className="min-w-0 flex-1 font-code text-ui"
            />
            <Button type="submit" size="sm" disabled={add.isPending || !token.trim()}>Add</Button>
          </div>
          {add.isError && <Problem>{add.error.message}</Problem>}
        </form>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={LINK} onClick={() => { add.reset(); setPasting(!pasting); }}>
          {pasting ? 'Sign in in the browser instead' : 'Paste a token instead'}
        </button>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/** Adding a Qwen Code API: the OpenAI-compatible endpoint, the model and its key (a local server needs none). */
function AddQwen({ onClose }: { onClose: () => void }) {
  const add = useAddSubscription();
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const field = (label: string, value: string, set: (v: string) => void, props: { type?: string; placeholder: string }) => (
    <label className="flex flex-col gap-1 text-ui text-muted-foreground">
      {label}
      <Input value={value} onChange={(e) => set(e.target.value)} spellCheck={false} autoComplete="off" disabled={add.isPending} className="font-code text-ui" {...props} />
    </label>
  );
  return (
    <form
      className="space-y-3 py-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ cli: 'qwen', baseUrl: baseUrl.trim(), model: model.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }, { onSuccess: onClose });
      }}
    >
      <div className="text-body font-medium text-foreground">Add a Qwen Code API</div>
      {field('Base URL', baseUrl, setBaseUrl, { placeholder: 'https://…/v1' })}
      {field('Model', model, setModel, { placeholder: 'qwen3-coder-plus' })}
      {field('API key', apiKey, setApiKey, { type: 'password', placeholder: 'Not needed for a local server' })}
      {add.isError && <Problem>{add.error.message}</Problem>}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={add.isPending || !baseUrl.trim() || !model.trim()}>Add</Button>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={add.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

type Adding = { cli: 'claude' | 'qwen'; from: Subscription | null } | null;

/** `onOpenAgents`: opens Settings › Agents, where each agent signs in to Codex on its own. */
export default function SubscriptionsTab({ onOpenAgents }: { onOpenAgents?: () => void }) {
  const { data: subs, isError } = useSubscriptions();
  const [adding, setAdding] = useState<Adding>(() => {
    const cli = takeAddForSettings();
    return cli ? { cli, from: null } : null;
  });

  if (!subs) {
    return isError
      ? <Problem>The cockpit host is not reachable. Check that the cockpit is running, then reopen Settings.</Problem>
      : <SettingsLoading rows={3} label="Reading the subscriptions…" />;
  }
  const of = (cli: SubscriptionCli) => subs.filter((s) => s.cli === cli);
  const close = () => setAdding(null);
  const addButton = (cli: 'claude' | 'qwen', label: string) => (
    <div className="py-2.5">
      <Button variant="outline" size="sm" onClick={() => setAdding({ cli, from: null })}><Plus aria-hidden />{label}</Button>
    </div>
  );

  const claude = of('claude');
  const codex = of('codex');
  const qwen = of('qwen');

  return (
    <>
      <SettingsSection title="Claude Code subscriptions">
        <SettingsCard divided>
          {claude.length === 0 && <div className={QUIET}>No Claude Code subscription yet.</div>}
          {claude.map((sub) => (
            <SubscriptionRow key={sub.id} sub={sub} onUseForMore={sub.kind === 'own' ? () => setAdding({ cli: 'claude', from: sub }) : undefined} />
          ))}
          {adding?.cli === 'claude' ? <AddClaude key={adding.from?.id ?? 'new'} from={adding.from} onClose={close} /> : addButton('claude', 'Add a Claude Code subscription')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Codex subscriptions"
        description={
          <>
            ChatGPT sign-ins can't be shared between agents, so each agent signs in to Codex on its own page in{' '}
            {onOpenAgents ? <button type="button" className={cn(LINK, 'min-h-0')} onClick={onOpenAgents}>Agents</button> : 'Agents'}.
          </>
        }
      >
        <SettingsCard divided>
          {codex.length === 0 && <div className={QUIET}>No agent is signed in to Codex yet.</div>}
          {codex.map((sub) => <SubscriptionRow key={sub.id} sub={sub} />)}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Qwen Code APIs">
        <SettingsCard divided>
          {qwen.length === 0 && <div className={QUIET}>No Qwen Code API yet.</div>}
          {qwen.map((sub) => <SubscriptionRow key={sub.id} sub={sub} />)}
          {adding?.cli === 'qwen' ? <AddQwen onClose={close} /> : addButton('qwen', 'Add a Qwen Code API')}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
