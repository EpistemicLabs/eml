// Cockpit addition: Settings › Spaces. Local | Shared, the spaces of that kind as a list, then the rows that add one.
// A space opens on its own page inside Settings (without opening it in the cockpit): its details (name, colour,
// agent), its brain (local) or members and invites (shared), WAL-safe backups, the technical details of a shared
// space, and deleting it — all from the host (GET /api/brain-info, /api/brain-backups). Read-only except rename,
// colour, agent, "Back up now", invites and delete. A new local space picks its agent, or a new one; switching the source to a remote brain and restoring a backup
// are later steps.
import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, FolderSearch, HardDriveDownload, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';

import AgentSignIn from '@/components/sign-in/AgentSignIn';
import { setSpaceSubscriptions, useBrowserSubscriptionSignIn, useSubscriptions, type SpaceUse, type SubscriptionCli } from '@/lib/subscriptions';
import { spaceTone } from '@/lib/space-color';
import { SPACE_HEADER } from '@/lib/space-header';
import { stateTitle, type Team } from '@/lib/team';
import { cn } from '@/lib/utils';
import { createSharedSpace, createSpace, joinSharedSpace, loadSpaces, moveSpaceToAgent, removeSpace, renameSpace, spaceRuns, switchSpace, useActiveSpace, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { Button, FOCUS, Select } from '@/shared/view/ui';
import SettingsCard from '../SettingsCard';
import { SpaceColorPicker } from '../SpaceColorPicker';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import { useSettingsSubPage } from '../SettingsSubPage';
import SettingsTabs from '../SettingsTabs';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { useAccount } from '../../hooks/useAccount';
import { useBrainInfo } from '../../hooks/useBrainInfo';
import { agentName, useAgents, type AgentInfo } from '../../hooks/useAgents';
import { joinsLabel, pendingJoins } from '../../hooks/useSettingsMarkers';
import { refreshTeams, useTeams } from '@/stores/useTeamStore';
import TeamSections, { TeamDetailRows, teamStatus } from './TeamSections';
import { when } from '@/lib/task-board';

type BrainBackup = { name: string; kind: 'manual' | 'pre-migration'; sizeBytes: number; createdAt: string };
type Kind = 'local' | 'shared';

const formatBytes = (bytes: number | null): string => {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

// control.db stores "YYYY-MM-DD HH:MM:SS" in UTC without a zone.
const formatDate = (value: string | null): string => {
  if (!value) return '—';
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? value : when(date.toISOString(), Date.now());
};

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as T;
}

/** The cockpit's main space, or the first space an agent is bound to (host isAgentMain): neither is deleted. */
function isMainSpace(space: SpaceInfo, spaces: SpaceInfo[]): boolean {
  return space.main || (space.agent !== null && spaces.find((s) => s.agent === space.agent)?.id === space.id);
}

function mainSpaceNote(space: SpaceInfo): string {
  return space.agentName ? `This is ${space.agentName}'s main space. It cannot be deleted.` : 'This is the main space. It cannot be deleted.';
}

const NO_AGENT = 'No agent bound — see the banner above';

/** The agent working in a space, by name. */
const agentOf = (space: SpaceInfo, agents: AgentInfo[]): string | null => space.agentName ?? agentName(agents, space.agent);

/** A space's line under its name in the list: where it stands and who works in it. */
function spaceLine(space: SpaceInfo, spaces: SpaceInfo[], agents: AgentInfo[], team: Team | undefined): string {
  if (space.shared) {
    if (!team?.shared) return 'Shared';
    const members = team.members.length;
    return `${stateTitle(team) ?? 'Live'} · ${members} ${members === 1 ? 'member' : 'members'}`;
  }
  const agent = agentOf(space, agents) ?? NO_AGENT;
  return space.main || isMainSpace(space, spaces) ? `Main space · ${agent}` : agent;
}

/** The colour dot that tells a space apart. */
function SpaceDot({ space, className }: { space: SpaceInfo; className?: string }) {
  return <span aria-hidden className={cn('size-2.5 flex-shrink-0 rounded-full', className)} style={{ backgroundColor: spaceTone(space) }} />;
}

export default function SpacesTab() {
  const spaces = useSpaces();
  const activeSpace = useActiveSpace();
  const [kind, setKind] = useState<Kind | null>(null);
  const tab: Kind = kind ?? (activeSpace?.shared ? 'shared' : 'local');
  const listed = spaces.filter((space) => (tab === 'shared' ? space.shared : !space.shared));
  // The space whose page is open: picked here, without opening it in the cockpit.
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = spaces.find((space) => space.id === openId);
  const { agents } = useAgents();
  const teams = useTeams();
  useEffect(() => { void loadSpaces(); }, []);

  if (opened) {
    return <SpacePage key={opened.id} space={opened} spaces={spaces} agents={agents} team={teams[opened.id]} onBack={() => setOpenId(null)} />;
  }

  return (
    <>
      <SettingsTabs
        items={[{ id: 'local', label: 'Local' }, { id: 'shared', label: 'Shared' }]}
        value={tab}
        onChange={setKind}
        ariaLabel="Local or shared spaces"
      />

      <SettingsSection>
        <SettingsCard divided>
          {listed.length === 0 && (
            <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
              {tab === 'shared' ? 'No shared space yet. Create one or join one with an invite link below.' : 'No local space yet. Create one below.'}
            </div>
          )}
          {listed.map((space) => {
            const joins = pendingJoins(teams[space.id]);
            return (
              <div key={space.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(space.id)}
                  className={cn('group flex min-h-(--target-comfortable) w-full items-center gap-3 py-2 text-left', FOCUS)}
                >
                  <SpaceDot space={space} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-foreground">{space.name}</span>
                    <span className="block truncate text-ui leading-4.5 text-(--color-v2-faint)">{spaceLine(space, spaces, agents, teams[space.id])}</span>
                  </span>
                  {joins > 0 && <SettingsSign tone="you" label={joinsLabel(joins)}>{joins}</SettingsSign>}
                  <ChevronRight aria-hidden className="size-4 flex-shrink-0 text-(--color-v2-faint) group-hover:text-foreground" />
                </button>
              </div>
            );
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Add">
        <SettingsCard divided>
          {tab === 'local' ? <NewLocalSpace agents={agents} spaces={spaces} /> : (
            <>
              <NewSharedSpace />
              <JoinSharedSpace />
            </>
          )}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

/** The agent picker's value for an agent made with the new space. */
const NEW_AGENT = 'new';

/** A new local brain and who works in it: an agent the home has (the main space's first), or a new one. */
function NewLocalSpace({ agents, spaces }: { agents: AgentInfo[]; spaces: SpaceInfo[] }) {
  const mainAgent = spaces.find((s) => s.main)?.agent ?? null;
  const [name, setName] = useState('');
  const [pickedAgent, setPickedAgent] = useState<string | null>(null);
  const [agentDraft, setAgentDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agentValue = pickedAgent ?? (agents.find((a) => a.id === mainAgent) ?? agents[0])?.id ?? null;
  const making = agentValue === NEW_AGENT;
  const agent = agents.find((a) => a.id === agentValue);

  const add = async () => {
    const trimmed = name.trim();
    if (!trimmed || (making && !agentDraft.trim())) return;
    setBusy(true);
    setError(null);
    // Its sessions run on its agent's subscriptions.
    const result = await createSpace(trimmed, making ? { newAgent: { name: agentDraft.trim() } } : agent ? { agent: agent.id } : {});
    setBusy(false);
    if ('error' in result) { setError(result.error); return; }
    setName('');
    setAgentDraft('');
    switchSpace(result.space);
  };

  return (
    <div className="pb-2.5">
      <SettingsRow
        label="New space"
        description={error ? <Problem>{error}</Problem> : 'A new local brain for your work, and the agent that works in it.'}
      />
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        {agentValue && (
          <Select aria-label="Agent of the new space" value={agentValue} onChange={(e) => setPickedAgent(e.target.value)} disabled={busy} className={cn(SETTINGS_INPUT_CLASS, 'w-auto')}>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            <option value={NEW_AGENT}>New agent…</option>
          </Select>
        )}
        {making && (
          <>
            <input
              value={agentDraft}
              onChange={(e) => setAgentDraft(e.target.value)}
              placeholder="Agent name"
              aria-label="Name of the new agent"
              maxLength={60}
              disabled={busy}
              className={cn(SETTINGS_INPUT_CLASS, 'w-36 max-md:w-auto max-md:flex-1')}
            />
          </>
        )}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name"
          aria-label="Space name"
          maxLength={40}
          disabled={busy}
          className={cn(SETTINGS_INPUT_CLASS, 'w-40 max-md:w-auto max-md:flex-1')}
        />
        <Button size="sm" variant="outline" type="submit" disabled={busy || !name.trim() || (making && !agentDraft.trim())}>
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
          Create
        </Button>
      </form>
    </div>
  );
}

/** The agent working in a space, and moving the space to another one: its chats move along, once its sessions stopped. */
const SPACE_CLIS: Record<SubscriptionCli, string> = { claude: 'Claude Code', codex: 'Codex', qwen: 'Qwen Code' };
const EMPTY_SPACE_USE: SpaceUse = { claude: null, codex: null, qwen: null };

/**
 * Whether the space's agent is signed in to a browser subscription it picked: if not, the sign-in right here; signed in
 * to another account than the subscription names, it says so (a warning, nothing is blocked).
 */
function SpaceBrowserStatus({ cli, agent, agentLabel, subscription }: { cli: 'claude' | 'codex'; agent: string; agentLabel: string; subscription: { id: string; name: string } }) {
  const status = useBrowserSubscriptionSignIn(cli, agent, subscription.id);
  if (status.isPending) return <span role="status" className="text-ui text-muted-foreground">Checking sign-in…</span>;
  if (status.isError) return <span role="status" className="text-ui text-muted-foreground">Could not check sign-in</span>;
  if (!status.data.signedIn) {
    return (
      <AgentSignIn
        provider={cli}
        agent={agent}
        subscription={subscription.id}
        quiet
        ariaLabel={`Sign in to ${subscription.name} for ${agentLabel}`}
        onDone={() => void status.refetch()}
      />
    );
  }
  const { account, expected } = status.data;
  if (account && expected && account.toLowerCase() !== expected.toLowerCase()) {
    return <span role="status" className="text-ui text-warn-ink">Signed in as {account}; this subscription is {expected}.</span>;
  }
  return <span role="status" className="text-ui text-muted-foreground">Signed in</span>;
}

function SpaceSubscriptions({ space }: { space: SpaceInfo }) {
  const subscriptions = useSubscriptions();
  const [draft, setDraft] = useState<SpaceUse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [kept, setKept] = useState(0);
  const selected = draft ?? space.use ?? EMPTY_SPACE_USE;
  const legacySignIn = Object.values(selected).includes('own');
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await setSpaceSubscriptions(space.id, selected);
      setKept(result.kept);
      await loadSpaces();
      setDraft(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection title="Runs on">
      <SettingsCard divided>
        {(Object.keys(SPACE_CLIS) as SubscriptionCli[]).map((cli) => {
          const choices = subscriptions.data?.filter((sub) => sub.cli === cli && sub.kind !== 'own') ?? [];
          const value = selected[cli];
          const picked = choices.find((sub) => sub.id === value);
          const browserSignIn = picked?.kind === 'signin';
          const missing = value && value !== 'own' && !choices.some((sub) => sub.id === value);
          return (
            <SettingsRow key={cli} label={SPACE_CLIS[cli]}>
              <Select
                aria-label={`${SPACE_CLIS[cli]} subscription`}
                className={cn(SETTINGS_INPUT_CLASS, 'max-w-full')}
                disabled={saving || !subscriptions.isSuccess}
                value={value ?? ''}
                onChange={(event) => setDraft({ ...selected, [cli]: event.target.value || null })}
              >
                <option value="">None</option>
                {value === 'own' && <option value="own" disabled>Agent’s sign-in</option>}
                {missing && <option value={value} disabled>Subscription unavailable</option>}
                {choices.map((sub) => <option key={sub.id} value={sub.id}>{sub.name}</option>)}
              </Select>
              {picked && browserSignIn && space.agent && cli !== 'qwen' && (
                <SpaceBrowserStatus cli={cli} agent={space.agent} agentLabel={space.agentName ?? space.agent} subscription={picked} />
              )}
              {cli === 'claude' && value === (space.use ?? EMPTY_SPACE_USE).claude && space.chrome?.claude === false && (
                <span className="text-ui text-muted-foreground">Runs without Chrome and without your claude.ai connectors.</span>
              )}
            </SettingsRow>
          );
        })}
        {subscriptions.isPending && <p role="status" className="py-2 text-ui">Loading subscriptions…</p>}
        {subscriptions.isError && <Problem>Subscriptions could not be loaded.</Problem>}
        {kept > 0 && <p role="status" className="py-2 text-ui text-muted-foreground">Some chat files stayed in the previous account folder because the destination already contained them.</p>}
        {error && <div role="alert"><Problem>{error}</Problem></div>}
        {draft && legacySignIn && (
          <p role="status" className="py-2 text-ui text-muted-foreground">Choose a subscription or None in place of each agent sign-in to save.</p>
        )}
        {draft && (
          <div className="flex gap-2 py-2.5">
            <Button size="sm" onClick={() => void save()} disabled={saving || legacySignIn}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
          </div>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function SpaceAgentRow({ space, agents }: { space: SpaceInfo; agents: AgentInfo[] }) {
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = space.agent;
  if (!current || agents.length === 0) return null;
  const target = agents.find((a) => a.id === pending);

  const move = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    const result = await moveSpaceToAgent(space, target.id);
    setBusy(false);
    if ('error' in result) {
      setError(result.code === 'SESSIONS_RUNNING' ? 'Sessions are running in this space. Stop its sessions first, then move it.' : result.error);
      return;
    }
    setPending(null);
  };

  return (
    <>
      <SettingsRow label="Agent" description={error ? <Problem>{error}</Problem> : undefined}>
        <Select
          aria-label="Agent"
          value={target?.id ?? current}
          onChange={(e) => { setError(null); setPending(e.target.value === current ? null : e.target.value); }}
          disabled={busy}
          className={cn(SETTINGS_INPUT_CLASS, 'w-auto')}
        >
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      </SettingsRow>
      {target && (
        <div className="space-y-3 py-2.5">
          <p className="text-ui leading-4.5 text-muted-foreground">
            Move “{space.name}” to {target.name}? Its chats move along and continue with {target.name}'s persona, subscriptions and tools. Its sessions have to be stopped first.
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void move()} disabled={busy}>
              {busy && <Loader2 aria-hidden className="animate-spin" />}
              Move
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setPending(null); setError(null); }} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
    </>
  );
}

/** One space's page: details, brain or team, backups, technical details, delete. */
function SpacePage({ space, spaces, agents, team, onBack }: { space: SpaceInfo; spaces: SpaceInfo[]; agents: AgentInfo[]; team: Team | undefined; onBack: () => void }) {
  const shownTeam = space.shared && team?.shared ? team : undefined;
  const agent = agentOf(space, agents);
  const blurb = space.shared
    ? ['Shared', shownTeam ? teamStatus(shownTeam) : null, shownTeam?.member ? `you are ${shownTeam.member.role === 'owner' ? 'an owner' : 'a member'}` : null].filter(Boolean).join(' · ')
    : `${isMainSpace(space, spaces) ? 'Main space' : 'Local'} · ${agent ? `${agent} works here` : NO_AGENT}`;
  useSettingsSubPage({ key: `${space.id}/${space.color ?? ''}`, title: space.name, lead: <SpaceDot space={space} className="size-3" />, blurb, back: 'Spaces', onBack });

  const { info, failed: infoFailed } = useBrainInfo(space.id);
  const [backups, setBackups] = useState<BrainBackup[]>([]);
  const [backingUp, setBackingUp] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [colorError, setColorError] = useState<string | null>(null);

  const commitRename = async () => {
    const name = renameDraft.trim();
    if (!name || name === space.name) { setRenaming(false); return; }
    const result = await renameSpace(space, name);
    if ('error' in result) { setRenameError(result.error); return; }
    setRenaming(false);
    setRenameError(null);
  };

  const inSpace = useCallback(
    (init?: RequestInit): RequestInit => ({ ...init, headers: { [SPACE_HEADER]: space.id } }),
    [space.id],
  );

  const loadBackups = useCallback(async () => {
    try {
      return (await getJson<{ backups: BrainBackup[] }>('/api/brain-backups', inSpace())).backups;
    } catch {
      return null;
    }
  }, [inSpace]);

  useEffect(() => {
    let current = true;
    setBackups([]);
    setBackupError(null);
    void loadBackups().then((list) => { if (current && list) setBackups(list); });
    return () => { current = false; };
  }, [loadBackups]);

  const backUpNow = async () => {
    setBackingUp(true);
    setBackupError(null);
    try {
      await getJson('/api/brain-backups', inSpace({ method: 'POST' }));
      const list = await loadBackups();
      if (list) setBackups(list);
    } catch {
      setBackupError('Backup failed — see the host log.');
    } finally {
      setBackingUp(false);
    }
  };

  const reveal = () => {
    void fetch('/api/brain-info/reveal', inSpace({ method: 'POST' }));
  };

  const fallback = infoFailed ? 'unavailable' : '…';

  const brainRows = (
    <>
      <SettingsRow label="Brain file" description={info?.brainFile ? <span className="font-code break-all">{info.brainFile}</span> : undefined}>
        <Button variant="ghost" size="sm" onClick={reveal} disabled={!info?.brainFile}>
          <FolderSearch aria-hidden />
          Show in Finder
        </Button>
      </SettingsRow>
      <SettingsRow label="Schema version" inline>
        <Mono>{info?.schemaVersion ?? fallback}</Mono>
      </SettingsRow>
      <SettingsRow label="Size" inline>
        <Mono>{info ? formatBytes(info.sizeBytes) : fallback}</Mono>
      </SettingsRow>
      <SettingsRow label="Last write" inline>
        <Mono>{info ? formatDate(info.modifiedAt) : fallback}</Mono>
      </SettingsRow>
      <SettingsRow label="Created" inline>
        <Mono>{info ? formatDate(info.createdAt) : fallback}</Mono>
      </SettingsRow>
    </>
  );

  return (
    <>
      <SettingsSection title="Details">
        <SettingsCard divided>
          <SettingsRow label="Name" description={renameError ? <Problem>{renameError}</Problem> : undefined} inline={!renaming}>
            {renaming ? (
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void commitRename(); }}>
                <input
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { setRenaming(false); setRenameError(null); } }}
                  maxLength={40}
                  autoFocus
                  aria-label="Space name"
                  className={cn(SETTINGS_INPUT_CLASS, 'w-40 max-md:w-auto max-md:flex-1')}
                />
                <Button size="sm" type="submit">Save</Button>
                <Button size="sm" variant="ghost" onClick={() => { setRenaming(false); setRenameError(null); }}>Cancel</Button>
              </form>
            ) : (
              <>
                <span className="min-w-0 truncate text-body text-muted-foreground">{space.name}</span>
                <Button variant="ghost" size="sm" onClick={() => { setRenaming(true); setRenameDraft(space.name); setRenameError(null); }}>
                  <Pencil aria-hidden />
                  Rename
                </Button>
              </>
            )}
          </SettingsRow>
          <SettingsRow label="Colour" description={colorError ? <Problem>{colorError}</Problem> : undefined}>
            <SpaceColorPicker space={space} onError={setColorError} />
          </SettingsRow>
          <SpaceAgentRow space={space} agents={agents} />
        </SettingsCard>
      </SettingsSection>

      {spaceRuns(space) ? <SpaceSubscriptions key={space.id} space={space} /> : space.problem && (
        <SettingsSection title="Runs on">
          <SettingsCard>
            <p role="status" className="py-2.5 text-ui leading-4.5 text-muted-foreground">{space.problem}</p>
          </SettingsCard>
        </SettingsSection>
      )}

      {!space.shared && (
        <SettingsSection title="Brain">
          <SettingsCard divided>{brainRows}</SettingsCard>
        </SettingsSection>
      )}

      {shownTeam && <TeamSections spaceId={space.id} team={shownTeam} />}

      <SettingsSection
        title="Backups"
        description="Consistent copies of the brain file, even while sessions write — kept in the backups folder (see Settings › Data). A copy is also taken automatically before every brain update; the newest 3 are kept."
      >
        <SettingsCard divided>
          <SettingsRow label="Back up now" description={backupError ? <Problem>{backupError}</Problem> : 'A full copy of the brain as it is right now'}>
            <Button variant="outline" size="sm" onClick={() => void backUpNow()} disabled={backingUp || !info?.brainFile}>
              {backingUp ? <Loader2 aria-hidden className="animate-spin" /> : <HardDriveDownload aria-hidden />}
              {backingUp ? 'Backing up…' : 'Back up now'}
            </Button>
          </SettingsRow>
          {backups.length === 0 ? (
            <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">No backups yet.</div>
          ) : (
            backups.map((b) => (
              <div key={b.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                <span className="flex min-w-0 items-baseline gap-2">
                  <Mono className="min-w-0 truncate">{b.name}</Mono>
                  {b.kind === 'pre-migration' && <span className="flex-shrink-0 text-ui text-(--color-v2-faint)">before update</span>}
                </span>
                <span className="flex-shrink-0 text-ui text-muted-foreground tabular-nums">
                  {formatDate(b.createdAt)} · {formatBytes(b.sizeBytes)}
                </span>
              </div>
            ))
          )}
        </SettingsCard>
      </SettingsSection>

      {space.shared && (
        <details className="group border-y border-border">
          <summary className={cn('flex min-h-(--target-comfortable) cursor-pointer list-none items-center gap-2 text-body font-medium text-foreground max-md:min-h-(--target-touch)', FOCUS)}>
            <ChevronRight aria-hidden className="size-3.5 flex-shrink-0 text-(--color-v2-faint) transition-transform duration-(--duration-fast) group-open:rotate-90" />
            Technical details
            <span className="ml-auto truncate text-ui font-normal text-(--color-v2-faint) max-md:hidden">relay, brain ID, your fingerprint, brain file</span>
          </summary>
          <SettingsCard divided className="*:last:border-b-0">
            {shownTeam && <TeamDetailRows team={shownTeam} />}
            {brainRows}
          </SettingsCard>
        </details>
      )}

      {space.shared === false && (
        isMainSpace(space, spaces)
          ? (
            <SettingsSection title={`Delete ${space.name}`}>
              <SettingsCard><div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">{mainSpaceNote(space)}</div></SettingsCard>
            </SettingsSection>
          )
          : <DeleteSpace space={space} onDeleted={onBack} />
      )}
    </>
  );
}

const spaceInput = SETTINGS_INPUT_CLASS;

/** An error under its row, in the stopped ink. */
function Problem({ children }: { children: React.ReactNode }) {
  return <span role="alert" className="text-stopped-ink">{children}</span>;
}

/** A new shared brain on the relay; it needs the EML account in the team-brain beta. */
function NewSharedSpace() {
  const account = useAccount();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!(account.status?.signedIn === true && account.status.beta)) {
    return <SettingsRow label="New shared space" description="Needs an EML account in the beta (Settings › Account)." />;
  }

  const create = async () => {
    setBusy(true);
    setError(null);
    const result = await createSharedSpace(name.trim());
    setBusy(false);
    if ('error' in result) { setError(result.error); return; }
    setName('');
    void refreshTeams();
    switchSpace(result.space);
  };

  return (
    <SettingsRow label="New shared space" description={error ? <Problem>{error}</Problem> : busy ? 'Talking to the relay…' : 'A brain you share with others.'}>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Shared space name" maxLength={40} disabled={busy} className={cn(spaceInput, 'w-40 max-md:w-auto max-md:flex-1')} />
        <Button size="sm" variant="outline" type="submit" disabled={busy || !name.trim()}>
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
          Create
        </Button>
      </form>
    </SettingsRow>
  );
}

/** Joining a shared space by the invite link its owner sent. */
function JoinSharedSpace() {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = async () => {
    setBusy(true);
    setError(null);
    const result = await joinSharedSpace('', link.trim());
    setBusy(false);
    if ('error' in result) { setError(result.error); return; }
    setLink('');
    void refreshTeams();
    switchSpace(result.space);
  };

  return (
    <SettingsRow label="Join a shared space" description={error ? <Problem>{error}</Problem> : busy ? 'Talking to the relay…' : 'With the invite link you were sent.'}>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void join(); }}>
        <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Invite link" aria-label="Invite link" spellCheck={false} disabled={busy} className={cn(spaceInput, 'w-56 font-code max-md:w-auto max-md:flex-1')} />
        <Button size="sm" variant="outline" type="submit" disabled={busy || !link.trim()}>Join</Button>
      </form>
    </SettingsRow>
  );
}

/** Deleting a local space: the host backs it up first, and its name has to be typed. */
function DeleteSpace({ space, onDeleted }: { space: SpaceInfo; onDeleted: () => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    const result = await removeSpace(space, typed);
    setBusy(false);
    if ('error' in result) setError(result.error);
    else onDeleted();
  };

  return (
    <SettingsSection title={`Delete ${space.name}`}>
      <SettingsCard>
        <SettingsRow
          label="Delete this space"
          description={error ? <Problem>{error}</Problem> : 'Its brain leaves this cockpit. A backup is made first. Type the name to confirm.'}
        >
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void remove(); }}>
            <input
              aria-label="Name of the space to delete"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={space.name}
              disabled={busy}
              className={cn(SETTINGS_INPUT_CLASS, 'w-40 max-md:w-auto max-md:flex-1')}
            />
            <Button variant="destructive" size="sm" type="submit" disabled={busy || typed !== space.name}>
              {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Trash2 aria-hidden />}
              Delete
            </Button>
          </form>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`block font-code text-ui text-foreground ${className ?? ''}`}>
      {children}
    </span>
  );
}
