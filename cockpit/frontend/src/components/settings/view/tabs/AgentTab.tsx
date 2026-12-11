// Settings › Agents: the home's agents, and the picked one read from its own
// brain (host GET /api/agents, GET /api/agents/:id/brain/…), the active space's
// until another is picked: where it works, its persona (the core profile in agent.<id>), its rules (in
// agent.<id> and in user.<handle> — the ones about the person are marked):
// those that load in every session (applies: always), then the situational
// ones with their trigger, collapsed as a whole — and what it knows about the people it
// works with (the core profiles in user.*). Read-only: the agent keeps these
// engrams itself when you ask it to. An entry written before the short format
// (rule over 200, profile over 400 characters) loads by title only — the boot
// counts it as legacy (core boot.ts); this tab says so. Its spaces are links to
// their pages, where what its sessions run on, start with and may do is set; its
// skills are switched per space in Settings › Skills. Why its sessions can't
// start heads its details. "New agent" at the right of the tabs opens its form
// under them.
import { useEffect, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';

import type { Engram, ListResponse } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AgentTile, Button, FOCUS, LINK } from '@/shared/view/ui';
import { useActiveSpace } from '@/stores/useSpaceStore';
import { showSpaceInSettings, takeAgentForSettings, useAgents, type AgentInfo } from '../../hooks/useAgents';
import SettingsCard, { SettingsLoading } from '../SettingsCard';
import { useSettingsNav } from '../SettingsNav';
import SettingsTabs from '../SettingsTabs';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import { NewAgentForm } from './AgentRuntime';

type AgentEngrams = { persona: Engram | null; rules: Engram[]; situational: Engram[]; people: Engram[] };

// The short format's limits (core validate.ts).
const RULE_MAX_CHARS = 200;
const PROFILE_MAX_CHARS = 400;

async function agentGet(agentId: string, params: Record<string, string>): Promise<ListResponse> {
  const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/brain/list?${new URLSearchParams(params)}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as ListResponse;
}

function useAgentEngrams(agentId: string | null, handle: string | null): { data: AgentEngrams | null; failed: boolean } {
  const [data, setData] = useState<AgentEngrams | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setData(null);
    setFailed(false);
    if (!agentId) return;
    let cancelled = false;
    const own = `agent.${agentId}`;
    Promise.all([
      agentGet(agentId, { type: 'profile', status: 'active', limit: '100' }),
      agentGet(agentId, { type: 'rule', scope: own, status: 'active', limit: '100' }),
      handle ? agentGet(agentId, { type: 'rule', scope: `user.${handle}`, status: 'active', limit: '100' }) : Promise.resolve({ count: 0, engrams: [] } as ListResponse),
    ]).then(
      ([profiles, ownRules, userRules]) => {
        if (cancelled) return;
        const core = profiles.engrams.filter((e) => e.properties?.core === true);
        // By the shown label: the agent's own titles carry its id as a prefix.
        const rules = [...ownRules.engrams, ...userRules.engrams].sort((a, b) => ruleLabel(a, agentId).localeCompare(ruleLabel(b, agentId)));
        setData({
          persona: core.find((e) => e.scope === own) ?? null,
          rules: rules.filter((e) => e.properties?.applies === 'always'),
          situational: rules.filter((e) => e.properties?.applies !== 'always'),
          people: core.filter((e) => e.scope.startsWith('user.')).sort((a, b) => a.scope.localeCompare(b.scope)),
        });
      },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [agentId, handle]);

  return { data, failed };
}

export default function AgentTab() {
  const space = useActiveSpace();
  const { agents, handle, loaded, failed: agentsFailed, reload } = useAgents();
  // Opened for one agent (the migration banner's sign-in), else the active space's.
  const [pickedId, setPickedId] = useState<string | null>(takeAgentForSettings);
  // The picked agent, else the active space's; a space without one shows the first agent of the home, if any.
  const shownId = pickedId ?? space?.agent;
  const agent: AgentInfo | null = (shownId ? agents.find((a) => a.id === shownId) : undefined) ?? agents[0] ?? null;
  const { data, failed } = useAgentEngrams(agent?.id ?? null, handle);
  const nav = useSettingsNav();
  const [adding, setAdding] = useState(false);
  const openSpace = (id: string) => { showSpaceInSettings(id); nav?.('spaces'); };
  const name = agent?.name ?? 'your agent';
  const problem = agentsFailed || failed
    ? <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">The cockpit could not read {agent ? `${name}'s brain` : 'the agents'}. Check that the cockpit is running, then reopen Settings.</p>
    : null;

  if (loaded && !agent) {
    return (
      <p className="text-ui leading-4.5 text-(--color-v2-faint)">
        This cockpit has no agent yet. The space's banner says what the agent upgrade waits for.
      </p>
    );
  }

  /** A group's rows while they load, or why they could not. */
  const pending = (rows: number) => problem ? <SettingsCard>{problem}</SettingsCard> : <SettingsLoading rows={rows} label={`Reading ${name}'s brain…`} />;

  return (
    <>
      <div className="flex flex-wrap items-end gap-2 border-b border-border max-md:items-center">
        {agents.length === 0 ? (
          <div className="min-w-0 flex-1 pb-1">{problem ?? <SettingsLoading rows={2} label="Reading the agents…" />}</div>
        ) : (
          <SettingsTabs
            items={agents.map((a) => ({ id: a.id, label: <><AgentTile name={a.name} />{a.name}</> }))}
            value={agent?.id}
            onChange={setPickedId}
            ariaLabel="Agents"
            className="min-w-0 flex-1 border-b-0"
          />
        )}
        {loaded && !adding && (
          <Button variant="outline" size="sm" className="mb-1" onClick={() => setAdding(true)}><Plus aria-hidden />New agent</Button>
        )}
      </div>
      {adding && (
        <NewAgentForm
          onCreated={async (id) => { await reload(); setPickedId(id); setAdding(false); }}
          onCancel={() => setAdding(false)}
          spacesLink={nav ? <button type="button" className={LINK} onClick={() => nav('spaces')}>Spaces</button> : 'Spaces'}
        />
      )}
      {agent && (
        <>
          <SettingsSection title="Details">
            <SettingsCard divided>
              {(agent.problem || !agent.ownRuntime) && (
                <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{agent.problem ?? 'This agent needs its own runtime before it can start sessions.'}</p>
              )}
              <SettingsRow label="Writes as" description="The agent stamped on every engram its sessions write" inline>
                <span className="block font-code text-ui text-foreground">{agent.id}</span>
              </SettingsRow>
              <SettingsRow label="Works in" description={agent.spaces.length === 0 ? 'No space yet.' : 'Open a space for what it runs on and what its sessions may do.'} inline>
                {agent.spaces.length > 0 && (
                  <ul aria-label="Works in the following spaces" className="flex flex-wrap justify-end gap-x-3 max-md:justify-start">
                    {agent.spaces.map((s) => (
                      <li key={s.id}>
                        {nav ? <button type="button" className={LINK} aria-label={`Open ${s.name}`} onClick={() => openSpace(s.id)}>{s.name}</button> : <span className="text-body text-muted-foreground">{s.name}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </SettingsRow>
              <SettingsRow label="Skills" description="Switched per space, for every agent in it." inline>
                {nav && <button type="button" className={LINK} onClick={() => nav('skills')}>Manage in Skills</button>}
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title="Persona" description={`Who ${name} is. Loaded at the start of every session in the spaces it works in.`}>
            {!data ? pending(3) : (
              <SettingsCard>
                <div className="py-2.5 text-body leading-relaxed whitespace-pre-wrap text-foreground">
                  {data.persona?.content ?? <span className="text-ui text-(--color-v2-faint)">No persona yet.</span>}
                  {data.persona && data.persona.content.length > PROFILE_MAX_CHARS && (
                    <div className="mt-2 text-ui leading-4.5 whitespace-normal text-(--color-v2-faint)">{legacyNote('profile', PROFILE_MAX_CHARS)}</div>
                  )}
                </div>
              </SettingsCard>
            )}
          </SettingsSection>

          <SettingsSection
            title={<>Always-on rules{data && data.rules.length > 0 && <span className="font-normal tabular-nums">{data.rules.length}</span>}</>}
            description={`How ${name} works with you. Loaded in every session. Open one to read it.`}
          >
            {!data ? pending(4) : (
              <SettingsCard divided>
                {data.rules.length === 0 && <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">No always-on rules.</div>}
                {data.rules.map((rule) => <RuleRow key={rule.id} rule={rule} agentId={agent.id} />)}
              </SettingsCard>
            )}
          </SettingsSection>

          <SettingsSection
            title="Situational rules"
            description={`Listed by title in every session; ${name} reads one in full when its trigger applies.`}
          >
            {!data ? pending(1) : (
              <SettingsCard>
                {data.situational.length === 0 && <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">No situational rules.</div>}
                {data.situational.length > 0 && (
                  <details className="group/all">
                    <summary className={cn('flex min-h-(--target-comfortable) cursor-pointer list-none items-center py-1 text-body font-medium text-foreground max-md:min-h-(--target-touch)', FOCUS)}>
                      <ChevronRight aria-hidden className="mr-1.5 size-3.5 flex-shrink-0 text-(--color-v2-faint) transition-transform duration-(--duration-fast) group-open/all:rotate-90" />
                      {data.situational.length} situational {data.situational.length === 1 ? 'rule' : 'rules'}
                    </summary>
                    <div className="border-t border-border *:border-b *:border-border *:last:border-b-0">
                      {data.situational.map((rule) => <RuleRow key={rule.id} rule={rule} agentId={agent.id} />)}
                    </div>
                  </details>
                )}
              </SettingsCard>
            )}
          </SettingsSection>

          <SettingsSection title="People" description={`What ${name} knows about the people it works with.`}>
            {!data ? pending(2) : (
              <SettingsCard divided>
                {data.people.length === 0 && <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">Nothing yet — it learns from your sessions.</div>}
                {data.people.map((profile) => (
                  <div key={profile.id} className="py-2.5">
                    <div className="font-code text-ui text-(--color-v2-faint)">{profile.scope.slice('user.'.length)}</div>
                    <div className="mt-1 text-body leading-relaxed whitespace-pre-wrap text-foreground">{profile.content}</div>
                    {profile.content.length > PROFILE_MAX_CHARS && (
                      <div className="mt-1 text-ui leading-4.5 text-(--color-v2-faint)">{legacyNote('profile', PROFILE_MAX_CHARS)}</div>
                    )}
                  </div>
                ))}
              </SettingsCard>
            )}
          </SettingsSection>
        </>
      )}
    </>
  );
}

/** One rule: its label (and trigger, for a situational one), the content on opening. */
function RuleRow({ rule, agentId }: { rule: Engram; agentId: string }) {
  const trigger = typeof rule.properties?.trigger === 'string' ? rule.properties.trigger : null;
  return (
    <details className="group py-1.5">
      <summary className={cn('flex min-h-(--target-comfortable) cursor-pointer list-none flex-col justify-center text-body font-medium text-foreground max-md:min-h-(--target-touch)', FOCUS)}>
        <span className="flex items-center">
          <ChevronRight aria-hidden className="mr-1.5 size-3.5 flex-shrink-0 text-(--color-v2-faint) transition-transform duration-(--duration-fast) group-open:rotate-90" />
          {ruleLabel(rule, agentId)}
        </span>
        {trigger && <span className="pl-5 text-ui leading-4.5 font-normal text-(--color-v2-faint)">When: {trigger}</span>}
      </summary>
      <div className="mt-1 pl-5 text-ui leading-4.5 whitespace-pre-wrap text-muted-foreground">{rule.content}</div>
      {rule.content.length > RULE_MAX_CHARS && (
        <div className="mt-1 pl-5 text-ui leading-4.5 text-(--color-v2-faint)">{legacyNote('rule', RULE_MAX_CHARS)}</div>
      )}
    </details>
  );
}

function legacyNote(kind: 'rule' | 'profile', max: number): string {
  return `Loads by title only until it is shortened to ${max} characters — ask your agent to rewrite this ${kind}.`;
}

/** "juno-engagement-style" → "Engagement style". */
function ruleLabel(rule: Engram, agentId: string): string {
  const title = rule.title ?? rule.content.split('\n')[0];
  const bare = agentId && title.startsWith(`${agentId}-`) ? title.slice(agentId.length + 1) : title;
  const words = bare.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : title;
}
