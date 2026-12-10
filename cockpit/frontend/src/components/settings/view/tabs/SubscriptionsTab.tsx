// Settings › Subscriptions & APIs: what the agents' sessions run on (host /api/subscriptions), one group per CLI, each
// subscription by its name with the agents on it. Claude Code: subscriptions signed in once (a token from `claude
// setup-token`, which the host gets by driving that sign-in, then named here), APIs billed per token (the Anthropic API,
// or Microsoft Foundry on Azure) and an agent's own sign-in, which "Use for more agents" turns into a shared one by
// signing in once more. Codex: APIs (Azure OpenAI, OpenAI API), and each agent's ChatGPT sign-in, which can't be
// shared between agents: each agent signs in on its own page in Agents. Qwen Code: APIs (endpoint, model, key).
// A kept one is renamed in place; one no agent uses can be removed, after a confirm. Picking one per agent is Settings
// › Agents.
import { useId, useState } from 'react';
import { Plus } from 'lucide-react';

import AgentSignIn, { type SignInAttempt } from '@/components/sign-in/AgentSignIn';
import { cn } from '@/lib/utils';
import {
  endpointHost, planLine, useAddSubscription, useRemoveSubscription, useRenameSubscription, useSubscriptions,
  type ApiService, type NewSubscription, type Subscription, type SubscriptionCli,
} from '@/lib/subscriptions';
import { AgentTile, Button, Input, LINK } from '@/shared/view/ui';
import { takeAddForSettings } from '../../hooks/useAgents';
import SettingsCard, { SettingsLoading } from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import QwenEndpointFields, { type QwenEndpointDraft } from './QwenEndpointFields';

const QUIET = 'py-2.5 text-ui leading-4.5 text-(--color-v2-faint)';
const FIELD = 'flex flex-col gap-1 text-ui text-muted-foreground';
/** What the name of a subscription is for, under its field. */
const NAME_HINT = 'What the agent pickers show.';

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

/** The name field of the add forms: required, with what it is for. */
function NameField({ value, onChange, disabled, placeholder }: { value: string; onChange: (value: string) => void; disabled?: boolean; placeholder: string }) {
  const id = useId();
  return (
    <div className={FIELD}>
      <label htmlFor={id}>Name</label>
      <Input id={id} aria-describedby={`${id}-hint`} value={value} onChange={(e) => onChange(e.target.value)} maxLength={80} autoComplete="off" disabled={disabled} placeholder={placeholder} />
      <span id={`${id}-hint`} className="text-(--color-v2-faint)">{NAME_HINT}</span>
    </div>
  );
}

/** A kept subscription's name, renamed in place: Save or Cancel. */
function RenameForm({ sub, onClose }: { sub: Subscription; onClose: () => void }) {
  const rename = useRenameSubscription();
  const [draft, setDraft] = useState(sub.name);
  return (
    <form
      className="space-y-2 pb-2.5"
      onSubmit={(e) => { e.preventDefault(); if (draft.trim()) rename.mutate({ id: sub.id, name: draft.trim() }, { onSuccess: onClose }); }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          autoFocus
          aria-label={`Name of ${sub.name}`}
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
          disabled={rename.isPending}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="sm" disabled={rename.isPending || !draft.trim()}>Save</Button>
        <Button variant="ghost" size="sm" disabled={rename.isPending} onClick={onClose}>Cancel</Button>
      </div>
      {rename.isError && <Problem>{rename.error.message}</Problem>}
    </form>
  );
}

/**
 * One subscription: its name, the agents on it, Rename for a kept one, Remove when no agent uses it (confirmed
 * first), "Use for more agents" for an own one.
 */
function SubscriptionRow({ sub, onUseForMore }: { sub: Subscription; onUseForMore?: () => void }) {
  const remove = useRemoveSubscription();
  const [asking, setAsking] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const kept = sub.kind !== 'own';
  return (
    <div>
      <SettingsRow label={sub.name} description={<AgentChips agents={sub.agents} />} inline>
        {kept && !renaming && !asking && (
          <button type="button" className={LINK} aria-label={`Rename ${sub.name}`} onClick={() => setRenaming(true)}>Rename</button>
        )}
        {sub.removable && !asking && !renaming && (
          <Button variant="ghost" size="sm" aria-label={`Remove ${sub.name}`} onClick={() => { remove.reset(); setAsking(true); }}>Remove</Button>
        )}
        {onUseForMore && <Button variant="ghost" size="sm" onClick={onUseForMore}>Use for more agents</Button>}
      </SettingsRow>
      {renaming && <RenameForm sub={sub} onClose={() => setRenaming(false)} />}
      {asking && (
        <div className="space-y-3 pb-2.5">
          <p className="text-ui leading-4.5 text-muted-foreground">Remove {sub.name}? To use it again, it has to be added again.</p>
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

const SIGN_IN_PATH = '/api/subscriptions/claude/sign-in';

/** What each field of an API asks for, by where it runs (Claude Code: Foundry, Anthropic; Codex: Azure, OpenAI). */
const API_SERVICES: Record<ApiService, {
  option: string; title: string; lead: string; url: string; urlHint: string; key: string; keyNeeded: boolean; model: string; modelNeeded: boolean;
  /** The host a resource name stands for, as the host makes the endpoint; null: the typed URL's own. */
  resourceHost: ((resource: string) => string) | null; defaultHost: string;
}> = {
  foundry: {
    option: 'Microsoft Foundry (Azure)', title: 'Microsoft Foundry',
    lead: 'Claude on Azure. Billed by Azure per token, not by a Claude subscription. It runs without the connectors of claude.ai.',
    url: 'Resource name or endpoint', urlHint: 'my-resource or https://my-resource.services.ai.azure.com/anthropic',
    key: 'Empty: signs in with az login on this computer', keyNeeded: false,
    model: 'Deployment name; empty: Claude Code\'s default model', modelNeeded: false,
    resourceHost: (r) => `${r}.services.ai.azure.com`, defaultHost: '',
  },
  anthropic: {
    option: 'Anthropic API', title: 'Anthropic API',
    lead: 'Billed per token by Anthropic, not by a Claude subscription. It runs without the connectors of claude.ai.',
    url: 'Base URL (only for a gateway)', urlHint: 'https://api.anthropic.com',
    key: 'From console.anthropic.com › API keys', keyNeeded: true,
    model: 'Empty: Claude Code\'s default model', modelNeeded: false,
    resourceHost: null, defaultHost: 'api.anthropic.com',
  },
  azure: {
    option: 'Azure OpenAI', title: 'Azure OpenAI',
    lead: 'Codex on Azure. Billed by Azure per token, not by a ChatGPT plan.',
    url: 'Resource name or endpoint', urlHint: 'my-resource, or the endpoint or Target URI from the Azure portal',
    key: 'The resource\'s key (Keys and Endpoint)', keyNeeded: true,
    model: 'Deployment name; empty: the one the Target URI names', modelNeeded: true,
    resourceHost: (r) => `${r}.openai.azure.com`, defaultHost: '',
  },
  openai: {
    option: 'OpenAI API', title: 'OpenAI API',
    lead: 'Billed per token by OpenAI, not by a ChatGPT plan.',
    url: 'Base URL (only for a gateway)', urlHint: 'https://api.openai.com/v1',
    key: 'sk-…', keyNeeded: true,
    model: 'Empty: Codex\'s default model', modelNeeded: false,
    resourceHost: null, defaultHost: 'api.openai.com',
  },
};

/**
 * An API of Claude Code or Codex: where it runs, its endpoint, key and model, and its name, which follows the
 * service, model and host until the user types one.
 */
function ApiForm({ cli, services, onClose, footer }: { cli: 'claude' | 'codex'; services: readonly ApiService[]; onClose: () => void; footer?: React.ReactNode }) {
  const add = useAddSubscription();
  const [service, setService] = useState<ApiService>(services[0]);
  const [draft, setDraft] = useState({ baseUrl: '', apiKey: '', model: '' });
  const [typedName, setTypedName] = useState<string | null>(null);
  const text = API_SERVICES[service];
  const baseUrl = draft.baseUrl.trim();
  const apiKey = draft.apiKey.trim();
  const typedModel = draft.model.trim();
  // The portal's Target URI names its deployment (…/openai/deployments/<name>/…): what the host takes when none is typed.
  const model = typedModel || (service === 'azure' ? /\/openai\/deployments\/([^/?#]+)/i.exec(baseUrl)?.[1] ?? '' : '');
  // A bare Azure resource name stands for its host, as the host makes the endpoint.
  const host = text.resourceHost && /^[a-z0-9][a-z0-9-]*$/i.test(baseUrl) ? text.resourceHost(baseUrl.toLowerCase()) : baseUrl ? endpointHost(baseUrl) : text.defaultHost;
  const name = typedName ?? planLine([text.title, model].filter(Boolean).join(' · '), host);
  // What is still missing, said on Add rather than by a greyed-out button.
  const missing = text.resourceHost && !baseUrl ? `${text.title} needs its resource name or endpoint.`
    : text.keyNeeded && !apiKey ? `${text.title} needs its API key.`
      : text.modelNeeded && !model ? `${text.title} needs the name of its deployment.` : null;
  const [tried, setTried] = useState(false);
  const field = (label: string, key: keyof typeof draft, placeholder: string) => (
    <label className={FIELD}>
      {label}
      <Input
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        type={key === 'apiKey' ? 'password' : undefined}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        disabled={add.isPending}
        className="font-code text-ui"
      />
    </label>
  );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (missing || !name.trim()) return;
        add.mutate({ cli, service, ...(baseUrl ? { baseUrl } : {}), ...(apiKey ? { apiKey } : {}), ...(typedModel ? { model: typedModel } : {}), name: name.trim() } as NewSubscription, { onSuccess: onClose });
      }}
    >
      <SettingsSegmented<ApiService>
        ariaLabel="Where the API runs"
        value={service}
        options={services.map((value) => ({ value, label: API_SERVICES[value].option }))}
        onChange={(next) => { add.reset(); setTried(false); setService(next); }}
        disabled={add.isPending}
      />
      <p className="text-ui leading-4.5 text-(--color-v2-faint)">{text.lead}</p>
      {field(text.url, 'baseUrl', text.urlHint)}
      {field('API key', 'apiKey', text.key)}
      {field('Model', 'model', text.model)}
      <NameField value={name} onChange={setTypedName} disabled={add.isPending} placeholder={cli === 'claude' ? 'e.g. Claude on Azure' : 'e.g. Codex on Azure'} />
      {tried && missing ? <Problem>{missing}</Problem> : add.isError && <Problem>{add.error.message}</Problem>}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={add.isPending || !name.trim()}>Add</Button>
        {footer}
      </div>
    </form>
  );
}

/** Adding a Codex API: Azure OpenAI or the OpenAI API. A ChatGPT sign-in stays per agent (Settings › Agents). */
function AddCodex({ onClose }: { onClose: () => void }) {
  return (
    <div className="space-y-3 py-2.5">
      <div className="text-body font-medium text-foreground">Add a Codex API</div>
      <ApiForm cli="codex" services={['azure', 'openai']} onClose={onClose} footer={<Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>} />
    </div>
  );
}

/**
 * Adding a Claude Code subscription: one sign-in in the browser (then its name, pre-filled with the plan and email
 * Claude Code reports, else the own sign-in it is made from), a token pasted from `claude setup-token` with a name, or
 * an API key (Microsoft Foundry or the Anthropic API). Sharing an own sign-in is a sign-in only.
 */
function AddClaude({ from, onClose }: { from: Subscription | null; onClose: () => void }) {
  const add = useAddSubscription();
  const [via, setVia] = useState<'browser' | 'token' | 'api'>('browser');
  const [token, setToken] = useState('');
  const fromName = from ? planLine(from.label, from.who) : '';
  const [name, setName] = useState(fromName);
  const [signingIn, setSigningIn] = useState(false);
  const [signedIn, setSignedIn] = useState<SignInAttempt | null>(null);
  const lead = from
    ? `To share it, sign in once more with ${from.who ?? 'the same email'} in your browser. Every agent you put on it then uses it, without signing in again.`
    : 'You sign in once in your browser. Every agent you put on this subscription then uses it, without signing in again.';

  const done = (attempt: SignInAttempt) => {
    setSignedIn(attempt);
    if (attempt.suggestedName) setName(attempt.suggestedName);
  };
  /** Closes the form; a token the host holds for a name is dropped with it. */
  const close = () => {
    if (signedIn) void fetch(`${SIGN_IN_PATH}/${encodeURIComponent(signedIn.id)}`, { method: 'DELETE' }).catch(() => {});
    onClose();
  };
  const submit = (input: { attempt: string } | { token: string }) => {
    if (name.trim()) add.mutate({ cli: 'claude', ...input, name: name.trim() }, { onSuccess: onClose });
  };

  return (
    <div className="space-y-3 py-2.5">
      <div>
        <div className="text-body font-medium text-foreground">{from ? `Share ${from.name}` : via === 'api' ? 'Add a Claude Code API' : 'Add a Claude Code subscription'}</div>
        {!signedIn && via !== 'api' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">{lead}</p>}
      </div>
      {signedIn ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit({ attempt: signedIn.id }); }}>
          <p className="text-ui leading-4.5 text-muted-foreground">Signed in. Name this subscription to add it.</p>
          <NameField value={name} onChange={setName} disabled={add.isPending} placeholder="e.g. Claude Max · you@example.com" />
          {add.isError && <Problem>{add.error.message}</Problem>}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={add.isPending || !name.trim()}>Add</Button>
            <Button variant="ghost" size="sm" disabled={add.isPending} onClick={close}>Cancel</Button>
          </div>
        </form>
      ) : via === 'browser' ? (
        <AgentSignIn provider="claude" path={SIGN_IN_PATH} onDone={done} onOpenChange={setSigningIn} />
      ) : via === 'api' ? (
        <ApiForm cli="claude" services={['anthropic', 'foundry']} onClose={onClose} />
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (token.trim()) submit({ token: token.trim() }); }}>
          <p className="text-ui leading-4.5 text-muted-foreground">
            Run <code className="font-code text-ui text-foreground">claude setup-token</code> in a terminal, sign in, and paste the token it prints.
          </p>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label="Token from claude setup-token"
            placeholder="sk-ant-oat…"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={add.isPending}
            className="font-code text-ui"
          />
          <NameField value={name} onChange={setName} disabled={add.isPending} placeholder="e.g. Claude Max · you@example.com" />
          {add.isError && <Problem>{add.error.message}</Problem>}
          <Button type="submit" size="sm" disabled={add.isPending || !token.trim() || !name.trim()}>Add</Button>
        </form>
      )}
      {!signedIn && !signingIn && (
        <div className="flex flex-wrap items-center gap-3">
          {via !== 'browser' && <button type="button" className={LINK} onClick={() => { add.reset(); setVia('browser'); }}>Sign in in the browser instead</button>}
          {via !== 'token' && <button type="button" className={LINK} onClick={() => { add.reset(); setVia('token'); }}>Paste a token instead</button>}
          {via !== 'api' && !from && <button type="button" className={LINK} onClick={() => { add.reset(); setVia('api'); }}>Use an API key instead</button>}
          <Button variant="ghost" size="sm" onClick={close}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

/**
 * Adding a Qwen Code API: the OpenAI-compatible endpoint, the model and its key (a local server needs none), and its
 * name, which follows the model and host until the user types one.
 */
function AddQwen({ onClose }: { onClose: () => void }) {
  const add = useAddSubscription();
  const [endpoint, setEndpoint] = useState<QwenEndpointDraft>({ baseUrl: '', model: '', apiKey: '' });
  const [typedName, setTypedName] = useState<string | null>(null);
  const baseUrl = endpoint.baseUrl.trim();
  const model = endpoint.model.trim();
  const apiKey = endpoint.apiKey.trim();
  const name = typedName ?? planLine(model, endpointHost(baseUrl));
  return (
    <form
      className="space-y-3 py-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ cli: 'qwen', baseUrl, model, ...(apiKey ? { apiKey } : {}), name: name.trim() }, { onSuccess: onClose });
      }}
    >
      <div className="text-body font-medium text-foreground">Add a Qwen Code API</div>
      <QwenEndpointFields value={endpoint} onChange={setEndpoint} disabled={add.isPending} keyPlaceholder="Not needed for a local server" />
      <NameField value={name} onChange={setTypedName} disabled={add.isPending} placeholder="e.g. Qwen at work" />
      {add.isError && <Problem>{add.error.message}</Problem>}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={add.isPending || !baseUrl || !model || !name.trim()}>Add</Button>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={add.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

type Adding = { cli: 'claude' | 'codex' | 'qwen'; from: Subscription | null } | null;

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
  const addButton = (cli: 'claude' | 'codex' | 'qwen', label: string) => (
    <div className="py-2.5">
      <Button variant="outline" size="sm" onClick={() => setAdding({ cli, from: null })}><Plus aria-hidden />{label}</Button>
    </div>
  );

  const claude = of('claude');
  const codex = of('codex');
  const qwen = of('qwen');

  return (
    <>
      <SettingsSection
        title="Claude Code subscriptions"
        description={
          <>
            A subscription signed in once, or an API key, runs without the connectors of claude.ai (Slack, Google Drive and others). An agent
            that needs them signs in on its own in{' '}
            {onOpenAgents ? <button type="button" className={cn(LINK, 'min-h-0')} onClick={onOpenAgents}>Agents</button> : 'Agents'}.
          </>
        }
      >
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
            An API (Azure OpenAI, OpenAI API) is added once here and serves any number of agents.
          </>
        }
      >
        <SettingsCard divided>
          {codex.length === 0 && <div className={QUIET}>No agent is signed in to Codex yet.</div>}
          {codex.map((sub) => <SubscriptionRow key={sub.id} sub={sub} />)}
          {adding?.cli === 'codex' ? <AddCodex onClose={close} /> : addButton('codex', 'Add a Codex API')}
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
