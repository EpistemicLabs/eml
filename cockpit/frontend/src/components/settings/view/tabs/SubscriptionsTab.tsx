// Settings › Subscriptions & APIs: the credentials the spaces' sessions run on (host /api/subscriptions), one group per
// CLI, each with how it signs in and a chip per space on it. Claude Code: browser sign-ins (the default; one folder
// per agent and subscription, with the claude.ai connectors and Claude in Chrome), subscriptions signed in once (a
// setup-token) and APIs billed per token (the Anthropic API, or Microsoft Foundry on Azure), both without the
// connectors and Chrome. Codex: ChatGPT browser sign-ins (the default) and APIs (Azure OpenAI, OpenAI API). Qwen Code:
// APIs. Spaces are added to a subscription here (one PATCH /api/spaces/:id each) and taken off it on their chip, except
// from the CLI their agent starts with; a browser sign-in is signed in per space on its chip, for the space's agent,
// which the page never names. One a space runs on can't be removed.
import { useEffect, useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, TriangleAlert, X } from 'lucide-react';

import AgentSignIn, { type SignInAttempt } from '@/components/sign-in/AgentSignIn';
import { useSignInNeeds, type SignInNeed } from '@/lib/sign-in-needs';
import { cn } from '@/lib/utils';
import {
  CLI_NAMES, HostError, endpointHost, planLine, setSpaceSubscriptions, subscriptionsKey, useAddSubscription,
  useRemoveSubscription, useRenameSubscription, useSubscriptions,
  type ApiService, type NewSubscription, type SpaceUse, type Subscription, type SubscriptionCli,
} from '@/lib/subscriptions';
import { loadSpaces, spaceRuns, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { Button, CHIP, Input, LINK } from '@/shared/view/ui';
import { takeAddForSettings, useAgents, type AgentInfo } from '../../hooks/useAgents';
import SettingsCard, { SettingsLoading } from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import QwenEndpointFields, { type QwenEndpointDraft } from './QwenEndpointFields';

const QUIET = 'py-2.5 text-ui leading-4.5 text-(--color-v2-faint)';
const FIELD = 'flex flex-col gap-1 text-ui text-muted-foreground';
/** What the name of a subscription is for, under its field. */
const NAME_HINT = 'What this page and Settings › Spaces call it.';
/** What a Claude Code setup-token or API runs without, and what it keeps. */
const NO_CONNECTORS = 'It runs without the claude.ai connectors and Claude in Chrome; the cockpit\'s plugins and MCP servers keep working.';
const EMPTY_USE: SpaceUse = { claude: null, codex: null, qwen: null };

function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** What a Claude Code setup-token or API runs without, after how it signs in. */
const WITHOUT = 'without claude.ai connectors and Claude in Chrome';
/** Who bills a Codex API per token. */
const BILLED_BY: Partial<Record<ApiService, string>> = { azure: 'Azure', openai: 'OpenAI' };

/** How a subscription signs in: a browser sign-in, a setup-token, or an API (its service, who bills it). */
function howItSignsIn(sub: Subscription): string {
  if (sub.kind === 'signin') return 'Browser sign-in';
  if (sub.kind === 'token') return `Setup-token · ${WITHOUT}`;
  const service = sub.endpoint?.service;
  if (sub.cli === 'claude') return `${service ? API_SERVICES[service].title : 'API'} · ${WITHOUT}`;
  if (sub.cli === 'codex' && service && BILLED_BY[service]) return `API · billed per token by ${BILLED_BY[service]}`;
  return 'API';
}

/** What a space runs on for a tool, as the add list says it ("no Claude Code subscription yet"). */
const SUB_WORD: Record<SubscriptionCli, string> = { claude: 'Claude Code subscription', codex: 'Codex subscription', qwen: 'Qwen Code API' };

/** Names as a sentence says them: "Main", "Main and test 2", "Main, test 2 and Research". */
const namesInWords = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');

/** A space's subscriptions with one tool's changed: what the host is sent. */
const withUse = (space: SpaceInfo, cli: SubscriptionCli, id: string | null): SpaceUse => ({ ...EMPTY_USE, ...space.use, [cli]: id });

/**
 * Why a space's subscriptions can't be sent as they are: the host takes the whole choice, and an old sign-in of its
 * agent ('own') on another tool is never sent back; null when they can.
 */
function oldSignInProblem(space: SpaceInfo, cli: SubscriptionCli): string | null {
  const old = (Object.keys(CLI_NAMES) as SubscriptionCli[]).find((other) => other !== cli && space.use?.[other] === 'own');
  return old ? `${space.name} still has an old sign-in for ${CLI_NAMES[old]}. Pick a ${SUB_WORD[old]} for it first.` : null;
}

/** Why the host refused a change of a space's subscriptions, in plain words. */
function changeProblem(space: string, err: unknown): string {
  const code = err instanceof HostError ? err.code : null;
  if (code === 'SESSIONS_RUNNING') return `Sessions are running in ${space}. Stop them first, then try again.`;
  if (code === 'SWITCHING') return `${space} is switching subscriptions. Try again in a moment.`;
  return (err as Error).message || 'The cockpit host is not reachable.';
}

/** Reads the subscriptions and the spaces again, after a space's subscriptions changed. */
function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: subscriptionsKey }), loadSpaces()]);
}

/**
 * A space on a subscription: its name, "· not signed in" where it can't start for the missing sign-in (the line under
 * the chips signs it in), and × to take it off, except on the tool its agent starts with (a setup-token or API says so
 * in place of ×).
 */
function SpaceChip({ sub, space, agent, unsigned, busy, onTakeOff }: { sub: Subscription; space: SpaceInfo; agent: AgentInfo | undefined; unsigned: boolean; busy: boolean; onTakeOff: () => void }) {
  const start = agent?.start ?? null;
  // Unknown while the agents load: no × until it is known.
  const startsHere = !start || start === sub.cli;
  return (
    <li className={cn(CHIP, 'hover:bg-card', !startsHere && 'pr-1')}>
      <span className="min-w-0 truncate">{space.name}</span>
      {unsigned && <span className="text-warn-ink">· not signed in</span>}
      {sub.kind !== 'signin' && start && startsHere && <span className="text-muted-foreground">{`· starts with ${CLI_NAMES[start]}`}</span>}
      {!startsHere && (
        <Button variant="ghost" size="icon-sm" aria-label={`Take ${space.name} off ${sub.name}`} disabled={busy} onClick={onTakeOff}>
          <X aria-hidden />
        </Button>
      )}
    </li>
  );
}

/**
 * Who can't start for a missing sign-in: one line per agent (its spaces share its sign-in), with the sign-in for that
 * agent, which the page never names. Codex names itself; Claude Code is the plain form.
 */
function SignInNeeded({ need }: { need: SignInNeed }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const sub = need.subscription;
  const what = sub.cli === 'claude' ? "can't start" : `can't start ${CLI_NAMES[sub.cli]} sessions`;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-ui text-foreground">
      <TriangleAlert aria-hidden className="size-3.5 flex-shrink-0 text-warn-ink" />
      <span className="min-w-0">{`${namesInWords(need.spaces.map((space) => space.name))} ${what} until you sign in to ${sub.name}.`}</span>
      <div className={cn(open && 'basis-full')}>
        <AgentSignIn
          provider={sub.cli as 'claude' | 'codex'}
          agent={need.agent}
          subscription={sub.id}
          quiet
          ariaLabel={`Sign in to ${sub.name}`}
          onOpenChange={setOpen}
          onDone={() => void qc.invalidateQueries({ queryKey: ['browser-subscription-sign-in'] })}
        />
      </div>
    </div>
  );
}

type Refusal = { message: string };

/**
 * Which spaces should run on a subscription: the other spaces that can run (an agent of their own runtime), each with
 * what it runs on for that tool now, and under them what checking them does. One change per checked space; what the
 * host refuses is said next to that space, which stays checked.
 */
function AddSpaces({ sub, subs, spaces, onClose, onKept }: { sub: Subscription; subs: Subscription[]; spaces: SpaceInfo[]; onClose: () => void; onKept: (names: string[]) => void }) {
  const refresh = useRefresh();
  const cli = sub.cli;
  const candidates = spaces.filter((space) => space.agent && spaceRuns(space) && space.use?.[cli] !== sub.id);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState<Record<string, Refusal>>({});
  const [busy, setBusy] = useState(false);
  const picked = candidates.filter((space) => checked.has(space.id));

  /** What the space runs on for this tool now: a subscription's name, its old sign-in, or null for nothing. */
  const runsOn = (space: SpaceInfo): string | null => {
    const now = space.use?.[cli] ?? null;
    return now === 'own' ? 'its old sign-in' : subs.find((item) => item.id === now)?.name ?? null;
  };
  const hint = (space: SpaceInfo): string => {
    const now = runsOn(space);
    if (!now) return `· no ${SUB_WORD[cli]} yet`;
    return checked.has(space.id) ? `· switches from ${now}` : `· runs on ${now}`;
  };
  const switching = picked.some((space) => runsOn(space) !== null);
  const count = picked.length;
  const label = count === 0 ? 'Use in spaces' : `${switching ? 'Switch' : 'Use in'} ${count} ${count === 1 ? 'space' : 'spaces'}`;
  const toggle = (id: string) => setChecked((now) => {
    const next = new Set(now);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const add = async () => {
    setBusy(true);
    const refusals: Record<string, Refusal> = {};
    const added: string[] = [];
    const kept: string[] = [];
    for (const space of picked) {
      const old = oldSignInProblem(space, cli);
      if (old) { refusals[space.id] = { message: old }; continue; }
      try {
        const result = await setSpaceSubscriptions(space.id, withUse(space, cli, sub.id));
        added.push(space.id);
        if ((result?.kept ?? 0) > 0) kept.push(space.name);
      } catch (err) {
        refusals[space.id] = { message: changeProblem(space.name, err) };
      }
    }
    if (added.length) await refresh();
    if (kept.length) onKept(kept);
    if (Object.keys(refusals).length === 0) { onClose(); return; }
    setBusy(false);
    setRefused(refusals);
    setChecked((now) => new Set([...now].filter((id) => !added.includes(id))));
  };

  return (
    <div role="group" aria-label={`Use ${sub.name} in another space`} className="flex max-w-full flex-col rounded-lg border border-border bg-card px-3 py-2.5 md:max-w-md">
      <p className="pb-1 text-ui text-muted-foreground">{`Which spaces should run on ${sub.name}?`}</p>
      {candidates.length === 0 && <p className="py-1 text-ui text-(--color-v2-faint)">No other space can run on it: a space needs an agent with a runtime of its own.</p>}
      {candidates.map((space) => {
        const refusal = refused[space.id];
        return (
          <div key={space.id}>
            <label className="flex min-h-(--target-comfortable) items-center gap-2.5 text-ui text-foreground">
              <input
                type="checkbox"
                className="size-4 flex-shrink-0 accent-foreground"
                checked={checked.has(space.id)}
                disabled={busy}
                onChange={() => toggle(space.id)}
              />
              <span className="min-w-0">{space.name}<span className="ml-1.5 text-(--color-v2-faint)">{hint(space)}</span></span>
            </label>
            {refusal && <div className="pb-1 pl-6.5"><Problem>{refusal.message}</Problem></div>}
          </div>
        );
      })}
      {picked.length > 0 && (
        <div data-effect className="space-y-0.5 pt-2 text-ui text-foreground">
          {picked.map((space) => {
            const now = runsOn(space);
            return (
              <p key={space.id}>
                <strong className="font-semibold">{space.name}</strong>
                {now ? ` switches from ${now} to ${sub.name}.` : ` starts running on ${sub.name}.`}
              </p>
            );
          })}
        </div>
      )}
      <div className="flex items-center gap-2 pt-2">
        <Button size="sm" disabled={count === 0} loading={busy} onClick={() => void add()}>{label}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
    </div>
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

/** Where a space's chat files stayed after a change. */
const keptNote = (names: string[]): string =>
  `Some chat files of ${namesInWords(names)} stayed in the folder of ${names.length === 1 ? 'its' : 'their'} previous subscription, because the new one already had them.`;

function SubscriptionRow({ sub, subs, spaces, agents, needs }: { sub: Subscription; subs: Subscription[]; spaces: SpaceInfo[]; agents: AgentInfo[]; needs: SignInNeed[] }) {
  const remove = useRemoveSubscription();
  const refresh = useRefresh();
  const [asking, setAsking] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [kept, setKept] = useState<string[]>([]);
  const [takingOff, setTakingOff] = useState<string | null>(null);
  const [takeOffProblem, setTakeOffProblem] = useState<string | null>(null);
  // Remove on one still in use: why not, until OK.
  const [inUse, setInUse] = useState(false);
  const on = spaces.filter((space) => space.use?.[sub.cli] === sub.id);
  const stillUsed = sub.removalProblem
    ?? `${namesInWords(on.map((space) => space.name))} still ${on.length === 1 ? 'runs' : 'run'} on ${sub.name}. Switch ${on.length === 1 ? 'it' : 'them'} to another subscription first.`;

  const takeOff = async (space: SpaceInfo) => {
    setTakeOffProblem(null);
    setKept([]);
    const old = oldSignInProblem(space, sub.cli);
    if (old) { setTakeOffProblem(old); return; }
    setTakingOff(space.id);
    try {
      const result = await setSpaceSubscriptions(space.id, withUse(space, sub.cli, null));
      if ((result?.kept ?? 0) > 0) setKept([space.name]);
    } catch (err) {
      setTakeOffProblem(changeProblem(space.name, err));
    }
    await refresh();
    setTakingOff(null);
  };

  return (
    <div data-subscription className="pb-2.5">
      <SettingsRow label={sub.name} description={howItSignsIn(sub)} inline>
        {!renaming && !asking && (
          <button type="button" className={LINK} aria-label={`Rename ${sub.name}`} onClick={() => setRenaming(true)}>Rename</button>
        )}
        {!asking && !renaming && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Remove ${sub.name}`}
            onClick={() => { remove.reset(); if (sub.removable) setAsking(true); else setInUse(true); }}
          >Remove</Button>
        )}
      </SettingsRow>
      {inUse && !sub.removable && (
        <div role="status" className="mb-2.5 flex flex-wrap items-center gap-2 rounded-lg bg-(--color-v2-band) px-3 py-2 text-ui text-foreground">
          <span className="min-w-0 flex-1">{stillUsed}</span>
          <Button variant="ghost" size="sm" onClick={() => setInUse(false)}>OK</Button>
        </div>
      )}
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
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ui text-muted-foreground">Used in</span>
          {on.length > 0 ? (
            <ul role="list" aria-label={`Spaces on ${sub.name}`} className="contents">
              {on.map((space) => (
                <SpaceChip
                  key={space.id}
                  sub={sub}
                  space={space}
                  agent={agents.find((agent) => agent.id === space.agent)}
                  unsigned={needs.some((need) => need.spaces.some((item) => item.id === space.id))}
                  busy={takingOff !== null}
                  onTakeOff={() => void takeOff(space)}
                />
              ))}
            </ul>
          ) : <span className="text-ui text-(--color-v2-faint)">no space yet</span>}
          {!adding && (
            <Button variant="outline" size="sm" aria-label={`Use ${sub.name} in another space`} onClick={() => { setKept([]); setAdding(true); }}>
              <Plus aria-hidden />Use in another space
            </Button>
          )}
        </div>
        {needs.map((need) => <SignInNeeded key={need.agent} need={need} />)}
        {takeOffProblem && <Problem>{takeOffProblem}</Problem>}
        {kept.length > 0 && <p role="status" className="text-ui leading-4.5 text-muted-foreground">{keptNote(kept)}</p>}
        {adding && <AddSpaces sub={sub} subs={subs} spaces={spaces} onClose={() => setAdding(false)} onKept={setKept} />}
      </div>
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
        {via === 'browser' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">A ChatGPT plan, signed in in the browser. Once it is added, add the spaces that run on it and sign in for each.</p>}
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
        {via === 'browser' && <p className="mt-px text-ui leading-4.5 text-(--color-v2-faint)">With your claude.ai connectors and Claude in Chrome. Once it is added, add the spaces that run on it and sign in for each.</p>}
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
  const spaces = useSpaces();
  const { agents } = useAgents();
  const needs = useSignInNeeds();
  const [adding, setAdding] = useState<Adding>(takeAddForSettings);
  useEffect(() => { void loadSpaces(); }, []);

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
  const row = (sub: Subscription) => (
    <SubscriptionRow key={sub.id} sub={sub} subs={subs} spaces={spaces} agents={agents} needs={needs.filter((need) => need.subscription.id === sub.id)} />
  );

  const claude = of('claude');
  const codex = of('codex');
  const qwen = of('qwen');

  return (
    <>
      <SettingsSection
        title="Claude Code subscriptions"
        description="A browser sign-in includes your claude.ai connectors and Claude in Chrome."
      >
        <SettingsCard divided>
          {claude.length === 0 && <div className={QUIET}>No Claude Code subscription yet.</div>}
          {claude.map(row)}
          {adding === 'claude' ? <AddClaude onClose={close} /> : addButton('claude', 'Add a Claude Code subscription')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Codex subscriptions">
        <SettingsCard divided>
          {codex.length === 0 && <div className={QUIET}>No Codex subscription yet.</div>}
          {codex.map(row)}
          {adding === 'codex' ? <AddCodex onClose={close} /> : addButton('codex', 'Add a Codex subscription')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Qwen Code APIs">
        <SettingsCard divided>
          {qwen.length === 0 && <div className={QUIET}>No Qwen Code API yet.</div>}
          {qwen.map(row)}
          {adding === 'qwen' ? <AddQwen onClose={close} /> : addButton('qwen', 'Add a Qwen Code API')}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
