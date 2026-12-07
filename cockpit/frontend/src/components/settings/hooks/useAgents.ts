// The home's human and agents as the host lists them (GET /api/agents): the
// human's handle and name, and per agent its id, display name, the brain's id,
// the spaces it works in and, for an agent with an environment of its own, its
// login, switches and sign-ins (host application/agents.ts AgentDetails).
// Settings › Account, Agents and Spaces read it when they open; Settings ›
// Agents creates agents and changes them (POST /api/agents, PATCH /api/agents/:id).
import { useCallback, useEffect, useState } from 'react';

import { errorText } from '@/lib/team';
import type { LLMProvider } from '@/types/app';

export type AgentSkills = 'all' | string[];

export type AgentInfo = {
  id: string;
  name: string;
  brainId: string;
  spaces: Array<{ id: string; name: string }>;
  /** Its sessions run in its own environment (its own folders per CLI). Missing from an older host. */
  ownRuntime?: boolean;
  /** The login its record names; null without one. */
  login?: string | null;
  chrome?: boolean | null;
  skills?: AgentSkills | null;
  /** Per agent CLI its record names: signed in in its own folders; null without a readable record. */
  signedIn?: Partial<Record<string, boolean>> | null;
  /** The endpoint Qwen Code runs with on its login (its sign-in in effect); null when none is set. Missing from an older host. */
  qwenEndpoint?: { baseUrl: string; model: string } | null;
  /** Why its sessions can't start now; null when they can. */
  problem?: string | null;
};

export type AgentsInfo = {
  /** The home's human: the handle every write carries. */
  handle: string | null;
  /** The home's human as people read it; one for every space. */
  name: string | null;
  agents: AgentInfo[];
};

async function readAgents(): Promise<AgentsInfo> {
  const res = await fetch('/api/agents');
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as AgentsInfo;
}

export function useAgents(): { agents: AgentInfo[]; handle: string | null; name: string | null; loaded: boolean; failed: boolean; reload: () => Promise<void> } {
  const [info, setInfo] = useState<AgentsInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readAgents().then(
      (value) => { if (!cancelled) setInfo(value); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, []);

  const reload = useCallback(async () => {
    try {
      setInfo(await readAgents());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  return { agents: info?.agents ?? [], handle: info?.handle ?? null, name: info?.name ?? null, loaded: info !== null, failed, reload };
}

/** An agent's display name by id, null while the list is not there or the id is unknown. */
export function agentName(agents: AgentInfo[], id: string | null): string | null {
  if (!id) return null;
  return agents.find((a) => a.id === id)?.name ?? null;
}

export type AgentAnswer = { agent: AgentInfo } | { error: string; code: string | null };

async function agentCall(path: string, method: 'POST' | 'PATCH', body: Record<string, unknown>, fallback: string): Promise<AgentAnswer> {
  try {
    const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const answer = (await res.json().catch(() => null)) as { agent?: AgentInfo; error?: { code?: string } } | null;
    if (!res.ok || !answer?.agent) return { error: errorText(answer, `${fallback} (${res.status}).`), code: answer?.error?.code ?? null };
    return { agent: answer.agent };
  } catch {
    return { error: 'The cockpit host is not reachable.', code: null };
  }
}

/** A new agent with its own environment, on the login picked. */
export const createAgent = (name: string, login: string) => agentCall('/api/agents', 'POST', { name, login }, 'Could not create the agent');

/** An agent's login, Chrome switch or skills. */
export const updateAgent = (id: string, change: { login?: string; chrome?: boolean; skills?: AgentSkills }) =>
  agentCall(`/api/agents/${encodeURIComponent(id)}`, 'PATCH', change, 'Could not change the agent');

// The agent Settings › Agents opens on next (the migration banner's "Sign in"); taken once.
let requestedAgent: string | null = null;

export function showAgentInSettings(id: string): void {
  requestedAgent = id;
}

export function takeAgentForSettings(): string | null {
  const id = requestedAgent;
  requestedAgent = null;
  return id;
}

// The CLI and login Settings › Models opens on next (Settings › Agents' "Set up" for Qwen Code); taken once.
export type ModelsTarget = { provider: LLMProvider; login: string };
let requestedModels: ModelsTarget | null = null;

export function showModelsInSettings(target: ModelsTarget): void {
  requestedModels = target;
}

export function takeModelsForSettings(): ModelsTarget | null {
  const target = requestedModels;
  requestedModels = null;
  return target;
}
