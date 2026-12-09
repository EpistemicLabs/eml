// Settings › Subscriptions & APIs: the credentials the spaces' sessions run on (host /api/subscriptions), one group per
// CLI, each with how it signs in and the spaces that select it. Claude Code: browser sign-ins (the default; one folder
// per agent and subscription, with the claude.ai connectors and Claude in Chrome), subscriptions signed in once (a
// setup-token) and APIs billed per token (the Anthropic API, or Microsoft Foundry on Azure), both without the
// connectors and Chrome. Codex: ChatGPT browser sign-ins (the default) and APIs (Azure OpenAI, OpenAI API). Qwen Code:
// APIs. Which one a space runs on is picked in Settings › Spaces; one a space selects can't be removed.
import { useId, useState } from 'react';
import { Plus } from 'lucide-react';

import AgentSignIn, { type SignInAttempt } from '@/components/sign-in/AgentSignIn';
import { cn } from '@/lib/utils';
import {
  endpointHost, planLine, useAddSubscription, useBrowserSubscriptionSignIn, useRemoveSubscription, useRenameSubscription, useSubscriptions,
  type ApiService, type NewSubscription, type Subscription, type SubscriptionCli,
} from '@/lib/subscriptions';
import { Button, Input, LINK, Select } from '@/shared/view/ui';
import { takeAddForSettings, useAgents } from '../../hooks/useAgents';
import SettingsCard, { SettingsLoading } from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import QwenEndpointFields, { type QwenEndpointDraft } from './QwenEndpointFields';

const QUIET = 'py-2.5 text-ui leading-4.5 text-(--color-v2-faint)';
const FIELD = 'flex flex-col gap-1 text-ui text-muted-foreground';
/** What the name of a subscription is for, under its field. */
const NAME_HINT = 'What the space pickers show.';
/** What a Claude Code setup-token or API runs without, and what it keeps. */
const NO_CONNECTORS = 'It runs without the claude.ai connectors and Claude in Chrome; the cockpit\'s plugins and MCP servers keep working.';

function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** How a subscription signs in: a browser sign-in, a setup-token, or the service of an API. */
function howItSignsIn(sub: Subscription): string {
  if (sub.kind === 'signin') return 'Browser sign-in';
  if (sub.kind === 'token') return 'Setup-token';
  return sub.endpoint?.service ? API_SERVICES[sub.endpoint.service].title : 'API';
}

/** How a subscription signs in and the spaces that select it; while they do, why it can't be removed. */
function SubscriptionUse({ sub, reasonId }: { sub: Subscription; reasonId: string }) {
  const spaces = sub.spaces ?? [];
  return (
    <>
      <span className="block">{`${howItSignsIn(sub)} · ${spaces.length ? `Used in ${spaces.join(', ')}` : 'No space uses it.'}`}</span>
      {!sub.removable && sub.removalProblem && <span id={reasonId} className="block">{sub.removalProblem}</span>}
    </>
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

function SubscriptionSignIn({ sub, cli }: { sub: Subscription; cli: 'claude' | 'codex' }) {
  const { agents, loaded, failed } = useAgents();
  const choices = agents.filter((agent) => agent.ownRuntime);
  const [picked, setPicked] = useState('');
  const agent = choices.find((item) => item.id === picked) ?? choices[0];
  const status = useBrowserSubscriptionSignIn(cli, agent?.id ?? null, sub.id);
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2.5">
      {agent ? (
        <>
          {choices.length > 1 && (
            <Select aria-label={`Agent for ${sub.name}`} value={agent.id} onChange={(event) => setPicked(event.target.value)}>
              {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>
          )}
          {status.isPending ? <span role="status" className="text-ui text-muted-foreground">Checking sign-in…</span>
            : status.data?.signedIn ? <span role="status" className="text-ui text-muted-foreground">Signed in for {agent.name}</span>
              : <AgentSignIn
                  key={agent.id}
                  provider={cli}
                  agent={agent.id}
                  subscription={sub.id}
                  ariaLabel={`Sign in to ${sub.name} for ${agent.name}`}
                  quiet
                  onDone={() => void status.refetch()}
                />}
        </>
      ) : (
        <span role="status" className="text-ui text-muted-foreground">
          {failed ? 'Could not load agents' : loaded ? 'Create an agent to sign in.' : 'Loading agents…'}
        </span>
      )}
    </div>
  );
}

function SubscriptionRow({ sub }: { sub: Subscription }) {
  const remove = useRemoveSubscription();
  const [asking, setAsking] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const reasonId = useId();
  return (
    <div>
      <SettingsRow label={sub.name} description={<SubscriptionUse sub={sub} reasonId={reasonId} />} inline>
        {!renaming && !asking && (
          <button type="button" className={LINK} aria-label={`Rename ${sub.name}`} onClick={() => setRenaming(true)}>Rename</button>
        )}
        {!asking && !renaming && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Remove ${sub.name}`}
            disabled={!sub.removable}
            aria-describedby={sub.removable ? undefined : reasonId}
            onClick={() => { remove.reset(); setAsking(true); }}
          >Remove</Button>
        )}
      </SettingsRow>
      {!renaming && !asking && sub.kind === 'signin' && sub.cli !== 'qwen' && <SubscriptionSignIn sub={sub} cli={sub.cli} />}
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
    lead: 'Claude on Azure. Billed by Azure per token, not by a Claude subscription.',
    url: 'Resource name or endpoint', urlHint: 'my-resource or https://my-resource.services.ai.azure.com/anthropic',
    key: 'Empty: signs in with az login on this computer', keyNeeded: false,
    model: 'Deployment name; empty: Claude Code\'s default model', modelNeeded: false,
    resourceHost: (r) => `${r}.services.ai.azure.com`, defaultHost: '',
  },
  anthropic: {
    option: 'Anthropic API', title: 'Anthropic API',
    lead: 'Billed per token by Anthropic, not by a Claude subscription.',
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

/**
 * A browser sign-in, added by its name: each agent then signs in to it on its row, into a folder of its own for this
 * subscription.
 */
function BrowserSignInForm({ cli, onClose }: { cli: 'claude' | 'codex'; onClose: () => void }) {
  const add = useAddSubscription();
  const [name, setName] = useState('');
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate({ cli, kind: 'signin', name: name.trim() }, { onSuccess: onClose }); }}>
      <NameField value={name} onChange={setName} disabled={add.isPending} placeholder={cli === 'claude' ? 'e.g. Claude Max · you@example.com' : 'e.g. ChatGPT Plus · you@example.com'} />
      {add.isError && <Problem>{add.error.message}</Problem>}
      <Button type="submit" size="sm" disabled={add.isPending || !name.trim()}>Add</Button>
    </form>
  );
}

/** The other ways to add one, and Cancel. */
function OtherWays({ ways, onClose }: { ways: Array<{ label: string; pick: () => void }>; onClose: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {ways.map((way) => <button key={way.label} type="button" className={LINK} onClick={way.pick}>{way.label}</button>)}
      <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
    </div>
  );
}

/** Adding a Codex subscription: a ChatGPT browser sign-in (the default), or an API (Azure OpenAI or the OpenAI API). */
function AddCodex({ onClose }: { onClose: () => void }) {
  const [via, setVia] = useState<'browser' | 'api'>('browser');
  return (
    <div className="space-y-3 py-2.5">
      <div>
        <div className="text-body font-medium text-foreground">{via === 'api' ? 'Add a Codex API' : 'Add a Codex subscription'}</div>
        {via === 'browser' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">A ChatGPT plan, signed in in the browser. Once it is added, sign in on its row for each agent that uses it.</p>}
      </div>
      {via === 'browser' ? <BrowserSignInForm cli="codex" onClose={onClose} /> : <ApiForm cli="codex" services={['azure', 'openai']} onClose={onClose} />}
      <OtherWays
        ways={via === 'browser' ? [{ label: 'Use an API key instead', pick: () => setVia('api') }] : [{ label: 'Sign in in the browser instead', pick: () => setVia('browser') }]}
        onClose={onClose}
      />
    </div>
  );
}

/**
 * Adding a Claude Code subscription: a browser sign-in (the default; named, then signed in per agent on its row), a
 * setup-token (signed in once in the browser, its name pre-filled with the plan and email Claude Code reports, or
 * pasted from `claude setup-token`), or an API key (Microsoft Foundry or the Anthropic API). A setup-token and an API
 * run without the claude.ai connectors and Claude in Chrome.
 */
function AddClaude({ onClose }: { onClose: () => void }) {
  const add = useAddSubscription();
  const [via, setVia] = useState<'browser' | 'token' | 'api'>('browser');
  const [tokenVia, setTokenVia] = useState<'signin' | 'paste'>('signin');
  const [token, setToken] = useState('');
  const [name, setName] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [signedIn, setSignedIn] = useState<SignInAttempt | null>(null);
  const lead = 'Spaces that select this setup-token subscription share its sign-in.';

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
        <div className="text-body font-medium text-foreground">
          {via === 'api' ? 'Add a Claude Code API' : via === 'token' ? 'Add a Claude Code setup-token subscription' : 'Add a Claude Code subscription'}
        </div>
        {via === 'browser' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">With your claude.ai connectors and Claude in Chrome. Once it is added, sign in on its row for each agent that uses it.</p>}
        {!signedIn && via === 'token' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">{lead}</p>}
        {via !== 'browser' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">{NO_CONNECTORS}</p>}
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
        <BrowserSignInForm cli="claude" onClose={onClose} />
      ) : via === 'token' && tokenVia === 'signin' ? (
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
        <OtherWays
          ways={[
            ...(via === 'token' ? [tokenVia === 'signin'
              ? { label: 'Paste a token instead', pick: () => { add.reset(); setTokenVia('paste'); } }
              : { label: 'Sign in for the token instead', pick: () => { add.reset(); setTokenVia('signin'); } }] : []),
            ...(via !== 'browser' ? [{ label: 'Use a browser sign-in instead', pick: () => { add.reset(); setVia('browser'); } }] : []),
            ...(via !== 'token' ? [{ label: 'Use a setup-token instead', pick: () => { add.reset(); setVia('token'); setTokenVia('signin'); } }] : []),
            ...(via !== 'api' ? [{ label: 'Use an API key instead', pick: () => { add.reset(); setVia('api'); } }] : []),
          ]}
          onClose={close}
        />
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

type Adding = 'claude' | 'codex' | 'qwen' | null;


export default function SubscriptionsTab() {
  const { data: subs, isError } = useSubscriptions();
  const [adding, setAdding] = useState<Adding>(takeAddForSettings);

  if (!subs) {
    return isError
      ? <Problem>The cockpit host is not reachable. Check that the cockpit is running, then reopen Settings.</Problem>
      : <SettingsLoading rows={3} label="Reading the subscriptions…" />;
  }
  const of = (cli: SubscriptionCli) => subs.filter((s) => s.cli === cli && s.kind !== 'own');
  const close = () => setAdding(null);
  const addButton = (cli: 'claude' | 'codex' | 'qwen', label: string) => (
    <div className="py-2.5">
      <Button variant="outline" size="sm" onClick={() => setAdding(cli)}><Plus aria-hidden />{label}</Button>
    </div>
  );

  const claude = of('claude');
  const codex = of('codex');
  const qwen = of('qwen');

  return (
    <>
      <SettingsSection
        title="Claude Code subscriptions"
        description="A browser sign-in brings your claude.ai connectors (Slack, Google Drive and others) and Claude in Chrome. A setup-token or an API key runs without them; the cockpit's plugins and MCP servers work on all of them. Each space picks its subscription in Settings › Spaces."
      >
        <SettingsCard divided>
          {claude.length === 0 && <div className={QUIET}>No Claude Code subscription yet.</div>}
          {claude.map((sub) => (
            <SubscriptionRow key={sub.id} sub={sub} />
          ))}
          {adding === 'claude' ? <AddClaude onClose={close} /> : addButton('claude', 'Add a Claude Code subscription')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Codex subscriptions"
        description="A ChatGPT browser sign-in, or an API (Azure OpenAI, OpenAI API) billed per token. Each space picks its subscription in Settings › Spaces."
      >
        <SettingsCard divided>
          {codex.length === 0 && <div className={QUIET}>No Codex subscription yet.</div>}
          {codex.map((sub) => <SubscriptionRow key={sub.id} sub={sub} />)}
          {adding === 'codex' ? <AddCodex onClose={close} /> : addButton('codex', 'Add a Codex subscription')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Qwen Code APIs" description="Each space picks its API in Settings › Spaces.">
        <SettingsCard divided>
          {qwen.length === 0 && <div className={QUIET}>No Qwen Code API yet.</div>}
          {qwen.map((sub) => <SubscriptionRow key={sub.id} sub={sub} />)}
          {adding === 'qwen' ? <AddQwen onClose={close} /> : addButton('qwen', 'Add a Qwen Code API')}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
