// The logins this cockpit keeps (host: /api/logins): one subscription per agent
// CLI, kept once and picked by any number of spaces. The home login uses the
// home's own config folders and can't be removed. Settings › Models lists and
// manages them; Settings › Spaces picks one per space.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { errorText } from '@/lib/team';
import { loadSpaces } from '@/stores/useSpaceStore';
import type { LLMProvider } from '@/types/app';

/** Who a provider's sign-in in a login belongs to; each part null when the CLI does not say. */
export interface LoginAccount {
  email: string | null;
  /** The plan as the CLI names it ("max", "chatgpt plus"); for an endpoint, its host. */
  plan: string | null;
}

export interface LoginProviderState {
  /** Signed in in the login's own folder (a space whose agent has not moved to its own runtime yet). */
  signedIn: boolean;
  account: LoginAccount | null;
  /** What the agents on it report from their own folders. Missing from an older host. */
  agents?: Array<{ id: string; account: LoginAccount }>;
  /** Its own account and its agents' are one. Missing from an older host. */
  accountsAgree?: boolean;
}

export interface LoginInfo {
  id: string;
  label: string;
  home: boolean;
  default: boolean;
  /** Ids of the spaces that use it. */
  spaces: string[];
  /** Ids of the agents whose environment runs on it. Missing from an older host. */
  agents?: string[];
  providers: Partial<Record<LLMProvider, LoginProviderState>>;
  /** Why the host would refuse to remove it, or null when it can be removed. */
  removalProblem: string | null;
}

export interface LoginsList {
  logins: LoginInfo[];
  defaultId: string;
}

const loginsKey = ['logins'] as const;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(body, `Request failed (${res.status})`));
  return body as T;
}

const send = (method: 'PATCH' | 'POST' | 'DELETE', body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

export function useLogins() {
  return useQuery({
    queryKey: loginsKey,
    queryFn: async (): Promise<LoginsList> => {
      const body = await request<Partial<LoginsList> | null>('/api/logins');
      return { logins: Array.isArray(body?.logins) ? body.logins : [], defaultId: body?.defaultId ?? '' };
    },
    staleTime: 15_000,
  });
}

/** A change to the logins also changes what spaces and providers say. */
function useLoginMutation<V, R>(run: (vars: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: loginsKey });
      void qc.invalidateQueries({ queryKey: ['agent-providers'] });
      void loadSpaces();
    },
  });
}

export const useCreateLogin = () =>
  useLoginMutation((label: string) => request<{ login: LoginInfo }>('/api/logins', send('POST', { label })));

export const useRenameLogin = () =>
  useLoginMutation(({ id, label }: { id: string; label: string }) =>
    request<{ login: LoginInfo }>(`/api/logins/${encodeURIComponent(id)}`, send('PATCH', { label })));

export const useSetDefaultLogin = () =>
  useLoginMutation((id: string) => request<{ login: LoginInfo }>(`/api/logins/${encodeURIComponent(id)}`, send('PATCH', { default: true })));

export const useRemoveLogin = () =>
  useLoginMutation((id: string) => request<void>(`/api/logins/${encodeURIComponent(id)}`, send('DELETE')));

export const useSetSpaceLogin = () =>
  useLoginMutation(({ space, login }: { space: string; login: string }) =>
    request<unknown>(`/api/spaces/${encodeURIComponent(space)}`, send('PATCH', { login })));

/** "name@example.com · Max", "Signed in" without account details, or "Not signed in". */
export function accountLine(state: LoginProviderState | undefined): string {
  if (!state?.signedIn) return 'Not signed in';
  const plan = state.account?.plan ? `${state.account.plan[0].toUpperCase()}${state.account.plan.slice(1)}` : null;
  return [state.account?.email, plan].filter(Boolean).join(' · ') || 'Signed in';
}

