// What the agents' sessions run on (host: /api/subscriptions): a Claude Code subscription signed in once (a token
// from `claude setup-token`) or an agent's own sign-in, a Qwen Code API (endpoint, model, key), and per Codex
// account the agents signed in to it (Codex signs in per agent; its sign-in can't be shared). Each has a name the user
// gives (an agent's own sign-in is named by its plan and email). Settings › Subscriptions & APIs lists them, adds,
// renames or removes one, and puts spaces on one (setSpaceSubscriptions). Secrets never come back from the host.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { errorText } from '@/lib/team';

export type SubscriptionCli = 'claude' | 'codex' | 'qwen';

/** Where a Claude Code API runs. */
export type ClaudeService = 'anthropic' | 'foundry';
/** Where a Codex API runs. */
export type CodexService = 'azure' | 'openai';
export type ApiService = ClaudeService | CodexService;

export interface Subscription {
  /** A stored one's id, or "own:<cli>:…" for an agent's own sign-in. */
  id: string;
  cli: SubscriptionCli;
  /** token: signed in once, shared; api: an endpoint with its key; own: an agent's own sign-in in its folder. */
  kind: 'token' | 'api' | 'own' | 'signin';
  /** What the user calls it (renamable); for an agent's own sign-in its plan and email. What the pickers show. */
  name: string;
  /** The plan as shown ("Claude Max", "ChatGPT Go"); for an API its model. */
  label: string | null;
  /** The email it is signed in with; for an API the endpoint's host. */
  who: string | null;
  /** The agents that run on it (own: the agents signed in with it). */
  agents: Array<{ id: string; name: string }>;
  /** The spaces that run on it, by name. */
  spaces?: string[];
  removable: boolean;
  removalProblem: string | null;
  /** An API's endpoint; a Claude Code API also says where it runs (Anthropic API or Microsoft Foundry). */
  endpoint?: { baseUrl: string; model: string; service?: ApiService };
}

export const subscriptionsKey = ['subscriptions'] as const;

/** The host's refusal: its message, and its code (SESSIONS_RUNNING, SWITCHING, …) where it names one. */
export class HostError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    throw new HostError(errorText(body, `Request failed (${res.status})`), typeof code === 'string' ? code : null);
  }
  return body as T;
}

const send = (method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

export function useSubscriptions() {
  return useQuery({
    queryKey: subscriptionsKey,
    queryFn: async (): Promise<Subscription[]> => {
      const body = await request<{ subscriptions?: Subscription[] } | null>('/api/subscriptions');
      return Array.isArray(body?.subscriptions) ? body.subscriptions : [];
    },
    staleTime: 15_000,
  });
}

/**
 * What adding one takes, with its name: a token printed by `claude setup-token`, the token a sign-in got (the host
 * holds it for its attempt), a Claude Code API (Anthropic API or Microsoft Foundry), or a Qwen Code API.
 */
export type NewSubscription =
  | { cli: 'claude' | 'codex'; kind: 'signin'; name: string }
  | { cli: 'claude'; token: string; name: string }
  | { cli: 'claude'; attempt: string; name: string }
  | { cli: 'claude'; service: ClaudeService; baseUrl?: string; model?: string; apiKey?: string; name: string }
  | { cli: 'codex'; service: CodexService; baseUrl?: string; model?: string; apiKey: string; name: string }
  | { cli: 'qwen'; baseUrl: string; model: string; apiKey?: string; name: string };

function useSubscriptionMutation<V, R>(run: (vars: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: subscriptionsKey });
      void qc.invalidateQueries({ queryKey: ['agent-providers'] });
    },
  });
}

export const useAddSubscription = () =>
  useSubscriptionMutation((input: NewSubscription) => request<{ subscription: Subscription }>('/api/subscriptions', send('POST', input)));

export const useRenameSubscription = () =>
  useSubscriptionMutation(({ id, name }: { id: string; name: string }) =>
    request<{ subscription: Subscription }>(`/api/subscriptions/${encodeURIComponent(id)}`, send('PATCH', { name })));

export const useRemoveSubscription = () =>
  useSubscriptionMutation((id: string) => request<void>(`/api/subscriptions/${encodeURIComponent(id)}`, send('DELETE')));

/** The CLI's name as the screens say it. */
export const CLI_NAMES: Record<SubscriptionCli, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' };

/** "Claude Max · name@example.com": the plan first, then who; either alone, or empty when neither is known. */
export function planLine(label: string | null | undefined, who: string | null | undefined): string {
  return [label, who].filter(Boolean).join(' · ');
}

/** The host of an endpoint as typed, without scheme and path; empty when it is no URL yet. */
export function endpointHost(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).host;
  } catch {
    return '';
  }
}

const capital = (word: string) => (word ? `${word[0].toUpperCase()}${word.slice(1)}` : word);

/**
 * A plan as a CLI reports it from an agent's own folder ("max", "chatgpt plus") as the screens say it ("Claude Max",
 * "ChatGPT Plus"); null when it reports none.
 */
export function planName(cli: SubscriptionCli, plan: string | null | undefined): string | null {
  const words = (plan ?? '').trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length === 0) return null;
  if (cli === 'claude') return ['Claude', ...words.filter((w) => w.toLowerCase() !== 'claude').map(capital)].join(' ');
  if (cli === 'codex') return ['ChatGPT', ...words.filter((w) => w.toLowerCase() !== 'chatgpt').map(capital)].join(' ');
  return words.map(capital).join(' ');
}

export type SpaceUse = Record<SubscriptionCli, string | null>;

export function setSpaceSubscriptions(id: string, use: SpaceUse) {
  return request<{ kept: number }>(`/api/spaces/${encodeURIComponent(id)}`, send('PATCH', { use }));
}

/** Whether an agent is signed in to a browser sign-in (its folder for it): one query, whoever asks (sign-in-needs.ts). */
export function browserSignInQuery(cli: SubscriptionCli, agent: string | null, subscription: string | null) {
  return {
    queryKey: ['browser-subscription-sign-in', cli, agent, subscription] as const,
    enabled: !!agent && !!subscription,
    // account: who is signed in there; expected: who the subscription names (either null when unknown).
    queryFn: () => request<{ signedIn: boolean; account?: string | null; expected?: string | null }>(
      `/api/providers/${cli}/sign-in?agent=${encodeURIComponent(agent ?? '')}&subscription=${encodeURIComponent(subscription ?? '')}`,
    ),
    staleTime: 0,
    retry: false,
  };
}

export function useBrowserSubscriptionSignIn(cli: SubscriptionCli, agent: string | null, subscription: string | null) {
  return useQuery(browserSignInQuery(cli, agent, subscription));
}
