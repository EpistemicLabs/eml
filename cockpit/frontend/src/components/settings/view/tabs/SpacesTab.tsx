// Cockpit addition: Settings › Spaces, built as Settings › Agents: one tab per space, local and shared alike (a shared
// one marked, one that can't start for a missing sign-in warned), sideways-scrolling, with "New space" at their right
// (its form opens under them: Local, Shared or Join with an invite). The picked space opens under the tabs (without
// opening it in the cockpit; the active space at first): who works in it, its details (name, colour, agent), what it
// runs on and starts with, saying first what stops it (a missing sign-in orange, a CLI it runs nothing on grey), what
// its sessions may do and its tools (SpaceSession.tsx), its brain (local) or members and invites (shared), WAL-safe
// backups, the technical details of a shared space, and deleting it — all from the host (GET /api/brain-info,
// /api/brain-backups). Switching the source to a remote brain and restoring a backup are later steps.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, FolderSearch, HardDriveDownload, Loader2, Pencil, Plus, Trash2, TriangleAlert, Users } from 'lucide-react';

import { useSignInNeeds, type SignInNeed } from '@/lib/sign-in-needs';
import { CLI_NAMES, type SubscriptionCli } from '@/lib/subscriptions';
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
import SettingsSegmented from '../SettingsSegmented';
import SettingsTabs from '../SettingsTabs';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { useAccount } from '../../hooks/useAccount';
import { useBrainInfo } from '../../hooks/useBrainInfo';
import { agentName, takeSpaceForSettings, useAgents, type AgentInfo } from '../../hooks/useAgents';
import { joinsLabel, pendingJoins } from '../../hooks/useSettingsMarkers';
import { refreshTeams, useTeams } from '@/stores/useTeamStore';
import { SpacePermissions, SpaceRunsOn, SpaceTools } from './SpaceSession';
import TeamSections, { TeamDetailRows, teamStatus } from './TeamSections';
import { when } from '@/lib/task-board';

type BrainBackup = { name: string; kind: 'manual' | 'pre-migration'; sizeBytes: number; createdAt: string };
type NewKind = 'local' | 'shared' | 'join';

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

/** Why it can't be deleted: "Main space" is the cockpit's only; an agent's first space is that agent's one. */
function undeletableNote(space: SpaceInfo): string {
  if (space.main || !space.agentName) return 'This is the main space. It cannot be deleted.';
  return `This is ${space.agentName}'s first space: the agent needs one. Give ${space.agentName} another space first to delete it.`;
}

const NO_AGENT = 'No agent bound — see the banner above';

/** The agent working in a space, by name. */
const agentOf = (space: SpaceInfo, agents: AgentInfo[]): string | null => space.agentName ?? agentName(agents, space.agent);

const CLIS: SubscriptionCli[] = ['claude', 'codex', 'qwen'];

/** "A", "A or B", "A, B or C". */
const orWords = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names.join(''));

/**
 * A space's line under its name in the list: who works in it, "Main space" for the cockpit's, then what stops it: a
 * missing sign-in, which keeps it from starting (orange), else the CLIs it runs nothing on (grey).
 */
function spaceLine(space: SpaceInfo, agents: AgentInfo[], team: Team | undefined, needs: SignInNeed[]): ReactNode {
  if (space.shared) {
    if (!team?.shared) return 'Shared';
    const members = team.members.length;
    return `${stateTitle(team) ?? 'Live'} · ${members} ${members === 1 ? 'member' : 'members'}`;
  }
  const lead = [agentOf(space, agents) ?? NO_AGENT, ...(space.main ? ['Main space'] : [])].join(' · ');
  if (!spaceRuns(space)) return lead;
  const unsigned = needs.find((need) => need.spaces.some((item) => item.id === space.id));
  if (unsigned) {
    return (
      <>
        {`${lead} · `}
        <TriangleAlert aria-hidden className="mr-1 inline size-3.5 align-text-bottom text-warn-ink" />
        <span className="text-warn-ink">{`${CLI_NAMES[unsigned.subscription.cli]} needs a sign-in`}</span>
      </>
    );
  }
  const missing = CLIS.filter((cli) => !space.use?.[cli]);
  return missing.length ? `${lead} · no ${orWords(missing.map((cli) => CLI_NAMES[cli]))}` : lead;
}

/** The colour dot that tells a space apart. */
function SpaceDot({ space, className }: { space: SpaceInfo; className?: string }) {
  return <span aria-hidden className={cn('size-2.5 flex-shrink-0 rounded-full', className)} style={{ backgroundColor: spaceTone(space) }} />;
}

export default function SpacesTab() {
  const spaces = useSpaces();
  const activeSpace = useActiveSpace();
  // The space shown: picked here (or on an agent's "Works in"), without opening it in the cockpit; the active one first.
  const [pickedId, setPickedId] = useState<string | null>(takeSpaceForSettings);
  const shown = spaces.find((space) => space.id === pickedId) ?? spaces.find((space) => space.id === activeSpace?.id) ?? spaces[0];
  const { agents } = useAgents();
  const teams = useTeams();
  const needs = useSignInNeeds();
  const [adding, setAdding] = useState(false);
  useEffect(() => { void loadSpaces(); }, []);

  return (
    <>
      <div className="flex flex-wrap items-end gap-2 border-b border-border max-md:items-center">
        {spaces.length === 0 ? (
          <div className="min-w-0 flex-1 py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">No space yet. Create one under New space.</div>
        ) : (
          <SettingsTabs
            items={spaces.map((space) => ({ id: space.id, label: <SpaceTabLabel space={space} team={teams[space.id]} unsigned={unsignedOf(space, needs)} /> }))}
            value={shown?.id}
            onChange={(id) => { setPickedId(id); setAdding(false); }}
            ariaLabel="Spaces"
            className="min-w-0 flex-1 border-b-0"
          />
        )}
        {!adding && (
          <Button variant="outline" size="sm" className="mb-1" onClick={() => setAdding(true)}><Plus aria-hidden />New space</Button>
        )}
      </div>

      {adding && <NewSpace agents={agents} spaces={spaces} onClose={() => setAdding(false)} />}

      {shown && (
        <SpacePage
          key={shown.id}
          space={shown}
          spaces={spaces}
          agents={agents}
          team={teams[shown.id]}
          status={spaceLine(shown, agents, teams[shown.id], needs)}
          onDeleted={() => setPickedId(null)}
        />
      )}
    </>
  );
}

/** The sign-in a space can't start without; undefined when none is missing. */
const unsignedOf = (space: SpaceInfo, needs: SignInNeed[]): SignInNeed | undefined => needs.find((need) => need.spaces.some((item) => item.id === space.id));

/** A space's tab: its colour dot and name, a shared one's mark, the joins waiting, and a warning while it can't start. */
function SpaceTabLabel({ space, team, unsigned }: { space: SpaceInfo; team: Team | undefined; unsigned: SignInNeed | undefined }) {
  const joins = pendingJoins(team);
  return (
    <>
      <SpaceDot space={space} />
      {space.name}
      {space.shared && <Users role="img" aria-label="Shared" className="size-3.5 flex-shrink-0 text-(--color-v2-faint)" />}
      {joins > 0 && <SettingsSign tone="you" label={joinsLabel(joins)}>{joins}</SettingsSign>}
      {unsigned && <TriangleAlert role="img" aria-label={`${CLI_NAMES[unsigned.subscription.cli]} needs a sign-in`} className="size-3.5 flex-shrink-0 text-warn-ink" />}
    </>
  );
}

/** A new space, under the tabs: a local one, a shared one, or one joined with an invite. */
function NewSpace({ agents, spaces, onClose }: { agents: AgentInfo[]; spaces: SpaceInfo[]; onClose: () => void }) {
  const [kind, setKind] = useState<NewKind>('local');
  return (
    <SettingsCard divided className="px-3">
      <div className="py-2.5">
        <SettingsSegmented
          value={kind}
          options={[{ value: 'local', label: 'Local' }, { value: 'shared', label: 'Shared' }, { value: 'join', label: 'Join with an invite' }]}
          onChange={setKind}
          ariaLabel="Kind of new space"
        />
      </div>
      {kind === 'local' && <NewLocalSpace agents={agents} spaces={spaces} onCancel={onClose} />}
      {kind === 'shared' && <NewSharedSpace />}
      {kind === 'join' && <JoinSharedSpace />}
      {kind !== 'local' && <div className="py-2"><Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button></div>}
    </SettingsCard>
  );
}

/** The agent picker's value for an agent made with the new space. */
const NEW_AGENT = 'new';

/** A new local brain and who works in it: an agent the home has (the main space's first), or a new one. */
function NewLocalSpace({ agents, spaces, onCancel }: { agents: AgentInfo[]; spaces: SpaceInfo[]; onCancel: () => void }) {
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
        <Button size="sm" type="submit" disabled={busy || !name.trim() || (making && !agentDraft.trim())}>
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
          Create
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </form>
    </div>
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
function SpacePage({ space, spaces, agents, team, status, onDeleted }: { space: SpaceInfo; spaces: SpaceInfo[]; agents: AgentInfo[]; team: Team | undefined; status: ReactNode; onDeleted: () => void }) {
  const shownTeam = space.shared && team?.shared ? team : undefined;
  const agent = agentOf(space, agents);
  const blurb = space.shared
    ? ['Shared', shownTeam ? teamStatus(shownTeam) : null, shownTeam?.member ? `you are ${shownTeam.member.role === 'owner' ? 'an owner' : 'a member'}` : null].filter(Boolean).join(' · ')
    : `${space.main ? 'Main space' : 'Local'} · ${agent ? `${agent} works here` : NO_AGENT}`;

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
      <p className="text-ui leading-4.5 text-(--color-v2-faint)">{blurb}</p>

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

      {spaceRuns(space) ? (
        <>
          <SpaceRunsOn space={space} status={status} />
          <SpacePermissions space={space} />
          <SpaceTools space={space} />
        </>
      ) : space.problem && (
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
              <SettingsCard><div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">{undeletableNote(space)}</div></SettingsCard>
            </SettingsSection>
          )
          : <DeleteSpace space={space} onDeleted={onDeleted} />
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
