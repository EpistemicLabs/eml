// The move of the agents into environments of their own (host: GET /api/runtime-migration): its state, what it did
// per agent, the spaces it held for a choice (split or merge), the subscription folders it made, the memory notes it
// imported and its problems. The migration banner reports it.
import { useQuery } from '@tanstack/react-query';

import { errorText } from '@/lib/team';

export type MigrationState = 'none' | 'planned' | 'applied' | 'held' | 'failed' | 'undone';

export interface MigratedAgent {
  id: string;
  name: string;
  /** A: its folders renamed into its own; B: new folders of its own; C: its record brought up to date. */
  kind: 'A' | 'B' | 'C';
  from: string;
  to: string;
  /** The agent CLIs it has to sign in to in its new folders. */
  signInNeeded: string[];
}

export interface HeldSpace {
  space: string;
  spaceName: string;
  /** The logins its agent's spaces ran on: the agent's first, then the others. */
  logins: string[];
}

/** A browser sign-in the step to subscriptions per space moved into an account folder of its agent. */
export interface MovedAccount {
  agent: string;
  agentName: string;
  cli: string;
  subscription: string;
  name: string;
  /** Its folder was renamed there; false: the account folder was there already, or another agent has the folder. */
  moved: boolean;
  from: string;
  to: string;
  /** Predicted: Claude Code on macOS signs in once more after a move. */
  signInNeeded: boolean;
}

/** A subscription's folder the move to one folder per subscription made. */
export interface SubscriptionFolder {
  subscription: string;
  name: string;
  cli: string;
  dir: string;
  /** The agent its sign-in runs for (the agent of its first space); never shown. Null: no space runs on it. */
  agent: string | null;
  /** A browser sign-in: signed in once after the move, nothing is carried into its folder. */
  signInNeeded: boolean;
}

export interface RuntimeMigration {
  state: MigrationState;
  at?: string;
  agents: MigratedAgent[];
  held: HeldSpace[];
  accounts: MovedAccount[];
  subscriptions: SubscriptionFolder[];
  memoryNotes: number;
  unmatched: string[];
  problems: string[];
}

const migrationKey = ['runtime-migration'] as const;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(body, `Request failed (${res.status})`));
  return body as T;
}

/** The migration as the host reports it; a host without it reads as nothing moved. */
export function useRuntimeMigration() {
  return useQuery({
    queryKey: migrationKey,
    queryFn: async (): Promise<RuntimeMigration> => {
      const body = await request<Partial<RuntimeMigration> | null>('/api/runtime-migration');
      return {
        state: body?.state ?? 'none',
        ...(typeof body?.at === 'string' ? { at: body.at } : {}),
        agents: Array.isArray(body?.agents) ? body.agents : [],
        held: Array.isArray(body?.held) ? body.held : [],
        accounts: Array.isArray(body?.accounts) ? body.accounts : [],
        subscriptions: Array.isArray(body?.subscriptions) ? body.subscriptions : [],
        memoryNotes: typeof body?.memoryNotes === 'number' ? body.memoryNotes : 0,
        unmatched: Array.isArray(body?.unmatched) ? body.unmatched : [],
        problems: Array.isArray(body?.problems) ? body.problems : [],
      };
    },
    staleTime: 60_000,
  });
}

/** The agent CLIs by the names people know them by. */
export const CLI_LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' };

export const cliLabel = (id: string): string => CLI_LABEL[id] ?? id;

/** "Juno", "Juno and Nova", "Juno, Nova and Vera". */
export function namesInWords(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
