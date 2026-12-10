// The home's human and agents as the host lists them (GET /api/agents): the
// human's handle and name, and per agent its id, display name, the brain's id,
// the spaces it works in and, for an agent with an environment of its own, the
// subscriptions it runs on, the CLI it starts with, its switches and its own sign-ins
// (host application/agents.ts AgentDetails). Settings › Account, Agents and Spaces read
// it when they open; Settings › Agents creates agents and changes them (POST /api/agents,
// PATCH /api/agents/:id). Every reader gets what any of them read last, so the nav's mark
// follows a change made on the Agents page.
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
  /** Per CLI what it runs on: a subscription's or an API's id, 'own' (its own sign-in), or null (none). Null without a v2 record. */
  use?: { claude: string | null; codex: 'own' | null; qwen: string | null } | null;
  /** The CLI its new sessions start with. */
  start?: SubscriptionCli | null;
  /** Its sessions ask before risky actions. */
  ask?: boolean | null;
  /** Its Codex network in the sandbox and reasoning effort; null without a record of its own. */
  codex?: { sandboxNetwork: boolean; reasoningEffort: string } | null;
  /** Per CLI: its sessions can start with it now. */
  ready?: Partial<Record<SubscriptionCli, boolean>> | null;
  /** Per CLI, who its own sign-in in its folder belongs to; null where it has none. */
  accounts?: Partial<Record<SubscriptionCli, { email: string | null; plan: string | null } | null>> | null;
  chrome?: boolean | null;
  skills?: AgentSkills | null;
  /** Per agent CLI its record names: signed in in its own folders; null without a readable record. */
  signedIn?: Partial<Record<string, boolean>> | null;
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
  use?: { claude?: string | null; qwen?: string | null };
  start?: SubscriptionCli;
  ask?: boolean;
  /** A part of its Codex settings. */
  codex?: { sandboxNetwork?: boolean; reasoningEffort?: string };
  chrome?: boolean;
  skills?: AgentSkills;
};

/** What an agent runs on and how: its subscriptions, the CLI it starts with, asking first, Chrome, its skills. */
export const updateAgent = (id: string, change: AgentChange) =>
  agentCall(`/api/agents/${encodeURIComponent(id)}`, 'PATCH', change, 'Could not change the agent');

/** Whether an agent with its own environment can't start sessions now: the CLI it starts with is not ready for it. */
export function cantStart(agent: AgentInfo): boolean {
  if (!agent.ownRuntime || !agent.start || !agent.ready) return false;
  return agent.ready[agent.start] !== true;
}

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
