// What the agents' sessions run on (host: /api/subscriptions): a Claude Code subscription signed in once (a token
// from `claude setup-token`) or an agent's own sign-in, a Qwen Code API (endpoint, model, key), and per Codex
// account the agents signed in to it (Codex signs in per agent; its sign-in can't be shared). Settings ›
// Subscriptions & APIs lists them and adds or removes one; Settings › Agents picks one per agent. Secrets never
// come back from the host.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { errorText } from '@/lib/team';

export type SubscriptionCli = 'claude' | 'codex' | 'qwen';

export interface Subscription {
  /** A stored one's id, or "own:<cli>:…" for an agent's own sign-in. */
  id: string;
  cli: SubscriptionCli;
  /** token: signed in once, shared; api: an endpoint with its key; own: an agent's own sign-in in its folder. */
  kind: 'token' | 'api' | 'own';
  /** The plan as shown ("Claude Max", "ChatGPT Go"); for an API its model. */
  label: string | null;
  /** The email it is signed in with; for an API the endpoint's host. */
  who: string | null;
  /** The agents that run on it (own: the agents signed in with it). */
  agents: Array<{ id: string; name: string }>;
  removable: boolean;
  removalProblem: string | null;
  endpoint?: { baseUrl: string; model: string };
}

export const subscriptionsKey = ['subscriptions'] as const;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(body, `Request failed (${res.status})`));
  return body as T;
}

const send = (method: 'POST' | 'DELETE', body?: unknown): RequestInit => ({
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

/** What adding one takes: a token printed by `claude setup-token`, or a Qwen Code API. */
export type NewSubscription =
  | { cli: 'claude'; token: string }
  | { cli: 'qwen'; baseUrl: string; model: string; apiKey?: string };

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

export const useRemoveSubscription = () =>
  useSubscriptionMutation((id: string) => request<void>(`/api/subscriptions/${encodeURIComponent(id)}`, send('DELETE')));

/** The CLI's name as the screens say it. */
export const CLI_NAMES: Record<SubscriptionCli, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' };

/** "Claude Max · name@example.com": the plan first, then who; either alone when the other is not known. */
export function subscriptionLine(sub: Pick<Subscription, 'label' | 'who'>): string {
  return [sub.label, sub.who].filter(Boolean).join(' · ') || 'Signed in';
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
