// The logins this cockpit keeps (host: /api/logins): one subscription per agent
// CLI, kept once and picked by any number of spaces. The home login is the
// sign-in the cockpit had before logins existed. Settings › Models lists and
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
  signedIn: boolean;
  account: LoginAccount | null;
}

export interface LoginInfo {
  id: string;
  label: string;
  home: boolean;
  default: boolean;
  /** Ids of the spaces that use it. */
  spaces: string[];
  providers: Partial<Record<LLMProvider, LoginProviderState>>;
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

/** Why a login can't be removed, or null when it can (the host says the same on a refusal). */
export function removalReason(login: LoginInfo, spaceName: (id: string) => string): string | null {
  if (login.home) return "The home login can't be removed.";
  if (login.default) return "The default login can't be removed; make another login the default first.";
  if (login.spaces.length > 0) return `Used by ${login.spaces.map(spaceName).join(', ')}; give those spaces another login first.`;
  return null;
}
