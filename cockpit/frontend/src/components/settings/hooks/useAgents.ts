// The home's human and agents as the host lists them (GET /api/agents): the
// human's handle and name, and per agent its id, display name, the brain's id,
// the spaces it works in and its stored skill list (host application/agents.ts
// AgentDetails). What sessions run on, start with and may do is each space's
// (Settings › Spaces). Settings › Account, Agents and Spaces read it when they open;
// Settings › Agents creates agents (POST /api/agents) and keeps their skill lists
// (PATCH /api/agents/:id). Every reader gets what any of them read last.
import { useCallback, useEffect, useState } from 'react';

import { errorText } from '@/lib/team';
import type { SubscriptionCli } from '@/lib/subscriptions';

export type AgentSkills = 'all' | string[];

export type AgentInfo = {
  id: string;
  name: string;
  brainId: string;
  spaces: Array<{ id: string; name: string }>;
  /** Its sessions run in its own environment (its own folders per CLI). Missing from an older host. */
  ownRuntime?: boolean;
  skills?: AgentSkills | null;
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

// The readers mounted now: a read by one reaches all of them.
const readers = new Set<(info: AgentsInfo) => void>();
const publish = (info: AgentsInfo) => { for (const reader of readers) reader(info); };

export function useAgents(): { agents: AgentInfo[]; handle: string | null; name: string | null; loaded: boolean; failed: boolean; reload: () => Promise<void> } {
  const [info, setInfo] = useState<AgentsInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const reader = (value: AgentsInfo) => { if (!cancelled) { setInfo(value); setFailed(false); } };
    readers.add(reader);
    readAgents().then(
      (value) => { if (!cancelled) setInfo(value); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; readers.delete(reader); };
  }, []);

  const reload = useCallback(async () => {
    try {
      publish(await readAgents());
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

/** A new agent with its own environment, on the usual subscriptions. */
export const createAgent = (name: string) => agentCall('/api/agents', 'POST', { name }, 'Could not create the agent');

export type AgentChange = {
  skills: AgentSkills;
};

/** An agent's stored skill list. */
export const updateAgent = (id: string, change: AgentChange) =>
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

// Where Settings › Subscriptions & APIs opens next (a space page's "Sign in", "Change", "Pick one"): a CLI's group,
// or one subscription's row in it; taken once.
export type SubscriptionsTarget = { cli: SubscriptionCli; subscription?: string };
let requestedTarget: SubscriptionsTarget | null = null;

export function showSubscriptionsAt(target: SubscriptionsTarget): void {
  requestedTarget = target;
}

export function takeSubscriptionsTarget(): SubscriptionsTarget | null {
  const target = requestedTarget;
  requestedTarget = null;
  return target;
}

// The space Settings › Spaces opens on next (Settings › Agents' "Works in"); taken once.
let requestedSpace: string | null = null;

export function showSpaceInSettings(id: string): void {
  requestedSpace = id;
}

export function takeSpaceForSettings(): string | null {
  const id = requestedSpace;
  requestedSpace = null;
  return id;
}

// The CLI whose "Add" form Settings › Subscriptions & APIs opens with next (Settings › Agents' "Add a
// subscription…", "Use for more agents"); taken once.
let requestedAdd: 'claude' | 'codex' | 'qwen' | null = null;

export function showAddInSettings(cli: 'claude' | 'codex' | 'qwen'): void {
  requestedAdd = cli;
}

export function takeAddForSettings(): 'claude' | 'codex' | 'qwen' | null {
  const cli = requestedAdd;
  requestedAdd = null;
  return cli;
}
