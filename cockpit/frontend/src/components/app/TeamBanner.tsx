// The strip for a shared space whose brain is not live (spec
// team-brain-membership-flows-spec §5): the title names the state, the body is
// the brain server's own read-only text — the one text a write would get —
// and a join shows the step it is at. A join that stopped before the brain
// had anything offers a new link (the host routes it to this space; the
// server replaces the stopped join) or the space's removal. The state comes
// from useTeamStore (GET /api/spaces/:id/team); nothing here is invented.
// A brain another member moved to a newer schema offers the update that
// reaches it, or a check for one (decision shared-brain-crossing-before-update).
import { useState } from 'react';
import { ArrowUpCircle, Link2, Loader2, RefreshCw, Users, XCircle } from 'lucide-react';

import { useAppUpdate } from '@/hooks/useAppUpdate';
import { deadJoin, joinStep, stateTitle, stateTone, updateReaches } from '@/lib/team';
import { cn } from '@/lib/utils';
import { joinSharedSpace, removeSpace, useActiveSpace } from '@/stores/useSpaceStore';
import { refreshTeams, useTeam } from '@/stores/useTeamStore';
import { Banner, BANNER_FIELD, BannerButton, BannerLink } from './Banner';

export default function TeamBanner() {
  const space = useActiveSpace();
  const team = useTeam(space?.id);
  const app = useAppUpdate();
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  if (!space || !space.shared || !team?.shared) return null;
  const title = stateTitle(team);
  if (!title) return null;
  const dead = deadJoin(team);
  const step = joinStep(team.state);
  const moved = team.state.kind === 'update_needed' && team.state.schema !== undefined;
  const latest = app.status?.available ? app.status.latest : null;
  const reaching = latest && updateReaches(team.state, latest.version) ? latest : null;
  const updating = app.phase === 'installing' || app.phase === 'restarting';

  const join = async () => {
    const value = link?.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    const result = await joinSharedSpace(space.name, value);
    setBusy(false);
    if ('error' in result) { setError(result.error); return; }
    setLink(null);
    void refreshTeams();
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await removeSpace(space);
    setBusy(false);
    if ('error' in result) setError(result.error);
  };

  return (
    <Banner
      tone={stateTone(team.state)}
      dismissKey={`team:${space.id}:${team.state.kind}`}
      icon={team.state.kind === 'joining' ? Users : XCircle}
      busy={busy || updating || team.state.kind === 'joining' || team.state.kind === 'catching_up'}
      detail={error ?? (moved ? app.error : null) ?? (moved && checked && !reaching && app.phase === 'idle'
        ? `No release for brain schema ${(team.state as { schema: number }).schema} on your update channel yet (Settings › About › Updates).`
        : null) ?? step ?? team.read_only}
      actions={(dead && link === null && (
        <>
          <BannerLink icon={Link2} onClick={() => setLink('')}>Paste a new link</BannerLink>
          <BannerLink icon={XCircle} onClick={() => void remove()}>Remove space</BannerLink>
        </>
      )) || (moved && !updating && app.phase !== 'installed-restart-needed' && (
        reaching
          ? <BannerButton onClick={() => void app.apply(reaching.version)}><ArrowUpCircle aria-hidden className="size-3" /> Update to v{reaching.version}</BannerButton>
          : <BannerLink icon={RefreshCw} onClick={() => { setChecked(true); void app.check(); }}>{app.phase === 'checking' ? 'Checking…' : 'Check for update'}</BannerLink>
      ))}
      below={dead && link !== null && (
        <form className="mt-2 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void join(); }}>
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://…/i/1/…"
            aria-label="Invite link"
            spellCheck={false}
            autoFocus
            disabled={busy}
            className={cn(BANNER_FIELD, 'min-w-0 flex-1 font-code')}
          />
          <BannerButton disabled={busy || !link.trim()} onClick={() => void join()}>{busy ? <Loader2 aria-hidden className="size-3 animate-spin" /> : 'Join'}</BannerButton>
          <BannerLink onClick={() => { setLink(null); setError(null); }}>Cancel</BannerLink>
        </form>
      )}
    >
      {title}
    </Banner>
  );
}
