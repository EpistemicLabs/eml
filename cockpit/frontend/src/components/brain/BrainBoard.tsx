// The Brain page: a reference built on a timeline. The filters sit in one row under the page header (search,
// mission, status, subject, tag, the type chips, Day · Type · Graph); the Day view shows "Due for review" first, then a
// column per day, newest first. A card opens the entry drawer as everywhere. Managing missions lives on Missions.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useQueries } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Flag, Hash, Layers, Search, X } from 'lucide-react';

import { brainGet } from '@/lib/api';
import { useEngramPanel } from '@/lib/engram-panel';
import { keys, usePendingReviews, useProjects, useSubjects, type ListFilters } from '@/lib/queries';
import { dayNumber, formatInZone, userTimeZone } from '@/lib/time-zone';
import type { Engram, EngramType, ListResponse, Project } from '@/lib/types';
import { cn } from '@/lib/utils';
import { preview } from '@/components/engram-row';
import { Item, Popover, QUIET, QUIET_SET } from '@/components/task-board/FilterBar';
import { Empty, FOCUS } from '@/shared/view/ui';
import { TypeDot, TypeToggle } from '@/shared/view/ui/EngramType';
import { BRAIN_TYPES, NO_MISSION, setBrainFilter, useBrainFilter, type BrainFilter, type BrainView } from '@/stores/useBrainFilterStore';
import GraphPanel from './GraphPanel';

/** How many entries the Day view loads per scope and step; scrolling to the end loads the next step. */
const DAY_STEP = 300;
/** Per type in the Type view. */
const TYPE_LIMIT = 100;
/** The search waits for a pause in typing before it asks the brain. */
const SEARCH_PAUSE_MS = 250;

const VIEWS: ReadonlyArray<[BrainView, string]> = [['day', 'Day'], ['type', 'Type'], ['graph', 'Graph']];

// ---- data ----

/** The scopes a mission filter covers: the mission and its sub-missions, the space's global scope, or everything. */
function scopesOf(mission: string | null, projects: Project[]): Array<string | undefined> {
  if (mission === null) return [undefined];
  if (mission === NO_MISSION) return ['global'];
  const ids = [mission];
  for (let i = 0; i < ids.length; i++) for (const p of projects) if (p.parent_mission === ids[i] && !ids.includes(p.id)) ids.push(p.id);
  return ids.map((id) => `mission.${id}`);
}

function baseFilters(f: BrainFilter): ListFilters & { tag?: string } {
  return {
    status: f.status === 'active' ? 'active' : undefined,
    subject: f.subject ?? undefined,
    tag: f.tag ?? undefined,
    search: f.q.trim() || undefined,
    order_by: 'created_at',
  };
}

/**
 * One list call per scope (a mission with sub-missions is several) and per extra filter, merged newest first. While a
 * call reloads (a new search, older days) the board keeps what it showed. `cutoff` is the oldest moment every call
 * covers in full: a call that came back with `limit` entries may have older ones, so anything older than its oldest
 * is left out until more is loaded, and no day shows gaps from one scope reaching further back than another.
 */
function useEntries(f: BrainFilter, projects: Project[], extra: Array<ListFilters & { limit: number }>) {
  const scopes = scopesOf(f.mission, projects);
  const calls = scopes.flatMap((scope) => extra.map((x) => ({ ...baseFilters(f), ...x, scope })));
  const results = useQueries({
    queries: calls.map((filters) => ({
      queryKey: keys.list(filters),
      queryFn: () => brainGet<ListResponse>('/list', { ...filters }),
      placeholderData: keepPreviousData,
    })),
  });
  const loading = results.some((r) => r.isLoading);
  const fetching = results.some((r) => r.isFetching);
  const error = results.find((r) => r.error)?.error ?? null;
  // Re-merge only when a call's data changed (useQueries hands out a new array on every render).
  const stamp = results.map((r) => `${r.dataUpdatedAt}:${r.data?.engrams.length ?? -1}`).join(',');
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const callsRef = useRef(calls);
  callsRef.current = calls;
  const merged = useMemo(() => {
    const seen = new Set<string>();
    const all: Engram[] = [];
    const cutoffs: string[] = [];
    resultsRef.current.forEach((r, i) => {
      const list = r.data?.engrams ?? [];
      for (const e of list) if (!seen.has(e.id)) { seen.add(e.id); all.push(e); }
      const oldest = list.at(-1)?.created_at;
      if (oldest && list.length >= callsRef.current[i].limit) cutoffs.push(oldest);
    });
    all.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    const cutoff: string | null = cutoffs.length ? cutoffs.reduce((a, b) => (a > b ? a : b)) : null;
    return { engrams: all, cutoff };
  }, [stamp]);
  return { ...merged, loading, fetching, error };
}

// ---- cards ----

const handle = (h: string | null | undefined) => (h ? h.charAt(0).toUpperCase() + h.slice(1) : '');

function author(e: Engram): string {
  const by = handle(e.ingested_by);
  const via = handle(e.agent);
  return via ? `${by} via ${via}` : by;
}

function scopeName(scope: string, names: Map<string, string>): string {
  if (scope.startsWith('mission.')) return names.get(scope.slice('mission.'.length)) ?? scope.slice('mission.'.length);
  if (scope === 'global') return 'No mission';
  return scope;
}

function EntryCard({ engram, names, ids }: { engram: Engram; names: Map<string, string>; ids: string[] }) {
  const { hrefFor, setSource } = useEngramPanel();
  const gone = engram.status !== 'active' && engram.status !== 'planned' && engram.status !== 'proposed';
  return (
    <Link to={hrefFor(engram.id)} onClick={() => setSource(ids)}
      className={cn('flex w-full shrink-0 flex-col gap-0.5 rounded-lg border border-border bg-card px-2.5 py-2 text-left shadow-card hover:border-border-strong', gone && 'border-dashed', FOCUS)}>
      <span className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-label text-muted-foreground">
        <TypeDot type={engram.type} />
        {engram.type}
        {gone && <span className="ml-auto font-medium normal-case tracking-normal">{engram.status}</span>}
      </span>
      <span className={cn('line-clamp-3 break-words text-ui font-medium', gone ? 'text-muted-foreground' : 'text-foreground')}>{preview(engram)}</span>
      <span className="truncate text-caption text-muted-foreground">{[scopeName(engram.scope, names), author(engram)].filter(Boolean).join(' · ')}</span>
    </Link>
  );
}

function Column({ title, count, you = false, children, empty }: { title: string; count: number | string; you?: boolean; children: ReactNode; empty?: string | null }) {
  return (
    <section aria-label={title}
      className={cn('flex min-w-(--container-board-col) flex-1 basis-0 flex-col gap-2 border-r border-border px-2.5 py-3 last:border-r-0 max-md:min-w-0 max-md:border-r-0 max-md:px-0 md:min-h-0', you && 'bg-(--color-v2-you-tint)')}>
      <div className={cn('flex h-7 shrink-0 items-center gap-2 px-1 text-body font-semibold', you && 'text-you-ink')}>
        <h2 className="m-0 min-w-0 truncate text-body font-semibold">{title}</h2>
        <span className="text-caption font-medium tabular-nums text-muted-foreground">{count}</span>
      </div>
      {empty && <Empty>{empty}</Empty>}
      <div className="flex flex-col gap-2 md:min-h-0 md:overflow-y-auto">{children}</div>
    </section>
  );
}

/**
 * The end of the day columns: once it scrolls into view, the next older days load by themselves. Where the browser
 * can't tell (no IntersectionObserver) it is a button.
 */
function LoadOlder({ loading, onLoad }: { loading: boolean; onLoad: () => void }) {
  const mark = useRef<HTMLDivElement>(null);
  const watch = typeof IntersectionObserver !== 'undefined';
  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;
  useEffect(() => {
    if (!watch || loading || !mark.current) return;
    const observer = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) onLoadRef.current(); });
    observer.observe(mark.current);
    return () => observer.disconnect();
  }, [watch, loading]);
  return (
    <div ref={mark} className="flex shrink-0 items-start px-2.5 py-3">
      {watch
        ? <span className="px-1 text-ui text-muted-foreground">{loading ? 'Loading older days…' : ''}</span>
        : <button type="button" onClick={onLoad} disabled={loading} className={cn(QUIET, 'border border-border')}>{loading ? 'Loading…' : 'Older days ›'}</button>}
    </div>
  );
}

// ---- filter row ----

function MissionFilter({ value, projects }: { value: string | null; projects: Project[] }) {
  const archived = useMemo(() => projects.filter((p) => p.status === 'archived').sort((a, b) => a.name.localeCompare(b.name)), [projects]);
  const tree = useMemo(() => {
    const open = projects.filter((p) => p.status !== 'archived');
    const ids = new Set(open.map((p) => p.id));
    const out: Array<{ p: Project; depth: number }> = [];
    const walk = (parent: string | null, depth: number) => {
      for (const p of open.filter((x) => (parent === null ? !x.parent_mission || !ids.has(x.parent_mission) : x.parent_mission === parent)).sort((a, b) => a.name.localeCompare(b.name))) {
        out.push({ p, depth });
        walk(p.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [projects]);
  const text = value === null ? 'All missions' : value === NO_MISSION ? 'No mission' : projects.find((p) => p.id === value)?.name ?? 'All missions';
  return (
    <Popover label="Mission" icon={<Flag aria-hidden className="size-3.5" />} text={text} set={value !== null}>
      {(close) => (
        <>
          <Item role="menuitemradio" checked={value === null} onSelect={() => { setBrainFilter({ mission: null }); close(); }}>All missions</Item>
          {tree.map(({ p, depth }) => (
            <Item key={p.id} role="menuitemradio" checked={value === p.id} onSelect={() => { setBrainFilter({ mission: p.id }); close(); }}>
              <span className={depth > 0 ? 'pl-3 text-muted-foreground' : undefined}>{depth > 0 ? '↳ ' : ''}{p.name}</span>
            </Item>
          ))}
          <Item role="menuitemradio" checked={value === NO_MISSION} onSelect={() => { setBrainFilter({ mission: NO_MISSION }); close(); }}>No mission</Item>
          {archived.length > 0 && (
            <>
              <span role="separator" className="mx-3 my-1 border-t border-border" />
              <span className="px-3 py-1 text-caption font-medium text-muted-foreground">Archived</span>
              {archived.map((p) => (
                <Item key={p.id} role="menuitemradio" checked={value === p.id} onSelect={() => { setBrainFilter({ mission: p.id }); close(); }}>
                  <span className="text-muted-foreground">{p.name}</span>
                </Item>
              ))}
            </>
          )}
        </>
      )}
    </Popover>
  );
}

function ChoiceFilter({ label, icon, all, value, options, onChange }: { label: string; icon: ReactNode; all: string; value: string | null; options: Array<{ id: string; name: string }>; onChange: (v: string | null) => void }) {
  const text = value === null ? all : options.find((o) => o.id === value)?.name ?? value;
  return (
    <Popover label={label} icon={icon} text={text} set={value !== null}>
      {(close) => (
        <>
          <Item role="menuitemradio" checked={value === null} onSelect={() => { onChange(null); close(); }}>{all}</Item>
          {options.map((o) => <Item key={o.id} role="menuitemradio" checked={value === o.id} onSelect={() => { onChange(o.id); close(); }}>{o.name}</Item>)}
          {options.length === 0 && <span className="px-3 py-1.5 text-ui text-muted-foreground">None yet.</span>}
        </>
      )}
    </Popover>
  );
}

function SearchField({ value }: { value: string }) {
  const input = useRef<HTMLInputElement>(null);
  // What is typed shows at once; the brain is asked after a pause in typing.
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  useEffect(() => {
    if (text === value) return;
    const t = setTimeout(() => setBrainFilter({ q: text }), SEARCH_PAUSE_MS);
    return () => clearTimeout(t);
  }, [text, value]);
  const clear = () => { setText(''); setBrainFilter({ q: '' }); };
  // "/" focuses the search while nobody is typing (⌘K stays the cockpit's palette).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <label className="flex h-7 w-(--container-board-col) shrink-0 items-center gap-1.5 rounded-md border border-border px-2 text-ui text-muted-foreground focus-within:border-border-strong">
      <Search aria-hidden className="size-3.5 shrink-0" />
      <input ref={input} type="search" value={text} placeholder="Search the brain…" aria-label="Search the brain"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && text) { e.stopPropagation(); clear(); } }}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden" />
      {text
        ? <button type="button" aria-label="Clear the search" onClick={clear} className={cn('grid size-4 place-items-center rounded-sm hover:text-foreground', FOCUS)}><X aria-hidden className="size-3" /></button>
        : <kbd className="font-code text-caption">/</kbd>}
    </label>
  );
}

function ViewSwitch({ view }: { view: BrainView }) {
  return (
    <div role="tablist" aria-label="View" className="flex h-7 shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5">
      {VIEWS.map(([v, label]) => (
        <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setBrainFilter({ view: v })}
          className={cn('h-6 rounded-sm px-2.5 text-ui text-muted-foreground hover:text-foreground aria-selected:bg-card aria-selected:text-foreground aria-selected:shadow-card', FOCUS)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Filters({ f, projects, tags }: { f: BrainFilter; projects: Project[]; tags: string[] }) {
  const subjects = useSubjects();
  const subjectOptions = (subjects.data?.subjects ?? []).filter((s) => s.status === 'active').map((s) => ({ id: s.id, name: s.name }));
  const tagOptions = [...new Set([...(f.tag ? [f.tag] : []), ...tags])].sort().map((t) => ({ id: t, name: t }));
  const toggle = (t: EngramType, solo: boolean) => {
    if (solo) {
      const isSolo = f.hidden.length === BRAIN_TYPES.length - 1 && !f.hidden.includes(t);
      setBrainFilter({ hidden: isSolo ? [] : BRAIN_TYPES.filter((x) => x !== t) });
      return;
    }
    setBrainFilter({ hidden: f.hidden.includes(t) ? f.hidden.filter((h) => h !== t) : [...f.hidden, t] });
  };
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border px-5 py-2">
      <div role="toolbar" aria-label="Filters" className="flex flex-wrap items-center gap-1">
        <SearchField value={f.q} />
        <MissionFilter value={f.mission} projects={projects} />
        <button type="button" aria-pressed={f.status === 'all'} title="Show superseded and closed entries too"
          onClick={() => setBrainFilter({ status: f.status === 'all' ? 'active' : 'all' })} className={cn(QUIET, f.status === 'all' && QUIET_SET)}>
          {f.status === 'all' ? 'All entries' : 'Active'}
        </button>
        <ChoiceFilter label="Subject" icon={<Layers aria-hidden className="size-3.5" />} all="Subjects" value={f.subject} options={subjectOptions} onChange={(subject) => setBrainFilter({ subject })} />
        <ChoiceFilter label="Tag" icon={<Hash aria-hidden className="size-3.5" />} all="Tags" value={f.tag} options={tagOptions} onChange={(tag) => setBrainFilter({ tag })} />
        <span className="flex-1" />
        <ViewSwitch view={f.view} />
      </div>
      {f.view !== 'graph' && (
        <div role="toolbar" aria-label="Types" className="flex flex-wrap items-center gap-1.5">
          {BRAIN_TYPES.map((t) => (
            <TypeToggle key={t} type={t} on={!f.hidden.includes(t)} onClick={(e) => toggle(t, e.metaKey || e.shiftKey)}
              title="Click to hide or show this type · Shift- or Cmd-click to show only this type" />
          ))}
        </div>
      )}
    </div>
  );
}

// ---- views ----

function dayLabel(at: number, now: number): string {
  const year = (t: number) => formatInZone(t, { year: 'numeric' });
  return formatInZone(at, { day: 'numeric', month: 'short', ...(year(at) === year(now) ? {} : { year: 'numeric' }) });
}

function NeedsYou({ f, projects, names }: { f: BrainFilter; projects: Project[]; names: Map<string, string> }) {
  const reviews = usePendingReviews();
  const scopes = scopesOf(f.mission, projects);
  const due = (reviews.data ?? []).filter((e) => scopes[0] === undefined || scopes.includes(e.scope));
  const ids = due.map((e) => e.id);
  const empty = reviews.isLoading ? 'Loading…' : reviews.error ? 'Failed to load what is due.' : due.length === 0 ? 'Nothing due for a review.' : null;
  return (
    <Column title="Due for review" count={due.length} you empty={empty}>
      {due.map((e) => <EntryCard key={e.id} engram={e} names={names} ids={ids} />)}
    </Column>
  );
}

/** The filters that decide what the brain is asked; a change starts the Day view over at its first step. */
const queryKeyOf = (f: BrainFilter) => JSON.stringify([f.mission, f.status, f.subject, f.tag, f.q]);

function DayView({ f, projects, names, onTags }: { f: BrainFilter; projects: Project[]; names: Map<string, string>; onTags: (tags: string[]) => void }) {
  const [paged, setPaged] = useState({ key: queryKeyOf(f), limit: DAY_STEP });
  const limit = paged.key === queryKeyOf(f) ? paged.limit : DAY_STEP;
  const { engrams, cutoff, loading, fetching, error } = useEntries(f, projects, [{ limit }]);
  useEffect(() => { onTags([...new Set(engrams.flatMap((e) => e.tags ?? []))].sort()); }, [engrams, onTags]);
  const shown = useMemo(
    () => engrams.filter((e) => e.type !== 'task' && !f.hidden.includes(e.type) && (cutoff === null || e.created_at >= cutoff)),
    [engrams, f.hidden, cutoff],
  );
  const days = useMemo(() => {
    const out: Array<{ key: number; label: string; items: Engram[] }> = [];
    const now = Date.now();
    const zone = userTimeZone();
    for (const e of shown) {
      const at = Date.parse(e.created_at);
      const key = dayNumber(at, zone);
      const last = out.at(-1);
      if (last && last.key === key) last.items.push(e);
      else out.push({ key, label: dayLabel(at, now), items: [e] });
    }
    return out;
  }, [shown]);
  const more = cutoff !== null;
  const older = () => setPaged({ key: queryKeyOf(f), limit: limit + DAY_STEP });
  return (
    <div className="flex min-h-0 flex-1 overflow-x-auto max-md:flex-col max-md:gap-6 max-md:overflow-x-visible max-md:px-4">
      <NeedsYou f={f} projects={projects} names={names} />
      {loading && <div className="px-5 py-4"><Empty>Loading the brain…</Empty></div>}
      {error && <div className="px-5 py-4"><Empty>Failed to reach the brain.</Empty></div>}
      {!loading && !error && days.length === 0 && (
        <div className="px-5 py-4"><Empty>{f.q.trim() ? `No matches for “${f.q.trim()}”` : 'Nothing here with these filters'}{more ? ' in the newest entries.' : '.'}</Empty></div>
      )}
      {days.map((d, i) => {
        const ids = d.items.map((e) => e.id);
        // The oldest day may go on past what is loaded.
        const partial = more && i === days.length - 1;
        return (
          <Column key={d.key} title={d.label} count={partial ? `${d.items.length}+` : d.items.length}>
            {d.items.map((e) => <EntryCard key={e.id} engram={e} names={names} ids={ids} />)}
          </Column>
        );
      })}
      {more && !loading && <LoadOlder loading={fetching} onLoad={older} />}
    </div>
  );
}

const TYPE_TITLES: Record<string, string> = {
  decision: 'Decisions', rule: 'Rules', note: 'Notes', reference: 'References', event: 'Events',
  learning: 'Learnings', status: 'Status', log: 'Logs',
};

function TypeView({ f, projects, names, onTags }: { f: BrainFilter; projects: Project[]; names: Map<string, string>; onTags: (tags: string[]) => void }) {
  const types = BRAIN_TYPES.filter((t) => !f.hidden.includes(t));
  const { engrams, loading, error } = useEntries(f, projects, types.map((type) => ({ type, limit: TYPE_LIMIT })));
  useEffect(() => { onTags([...new Set(engrams.flatMap((e) => e.tags ?? []))].sort()); }, [engrams, onTags]);
  return (
    <div className="flex min-h-0 flex-1 overflow-x-auto max-md:flex-col max-md:gap-6 max-md:overflow-x-visible max-md:px-4">
      <NeedsYou f={f} projects={projects} names={names} />
      {error && <div className="px-5 py-4"><Empty>Failed to reach the brain.</Empty></div>}
      {types.map((t) => {
        const items = engrams.filter((e) => e.type === t);
        const ids = items.map((e) => e.id);
        return (
          <Column key={t} title={TYPE_TITLES[t] ?? t} count={items.length} empty={items.length > 0 ? null : loading ? 'Loading…' : 'None.'}>
            {items.map((e) => <EntryCard key={e.id} engram={e} names={names} ids={ids} />)}
          </Column>
        );
      })}
    </div>
  );
}

function GraphView({ f }: { f: BrainFilter }) {
  if (f.mission === null || f.mission === NO_MISSION) {
    return <div className="px-5 py-6"><Empty>Pick a mission to see its graph.</Empty></div>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <GraphPanel key={f.mission} projectId={f.mission} />
    </div>
  );
}

export default function BrainBoard() {
  const stored = useBrainFilter();
  const projectsQuery = useProjects();
  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data]);
  const names = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  // A remembered mission that this space doesn't have (or can't list) shows everything, and the filter says so.
  const known = stored.mission === null || stored.mission === NO_MISSION || names.has(stored.mission);
  const f = known ? stored : { ...stored, mission: null };
  const [tags, setTags] = useState<string[]>([]);
  const onTags = useCallback((next: string[]) => setTags((prev) => (prev.join('\n') === next.join('\n') ? prev : next)), []);
  // Wait for the missions before asking the brain: a mission filter needs them to know its sub-missions.
  const ready = !projectsQuery.isLoading;
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <Filters f={f} projects={projects} tags={tags} />
      {!ready && <div className="px-5 py-4"><Empty>Loading the brain…</Empty></div>}
      {ready && f.view === 'day' && <DayView f={f} projects={projects} names={names} onTags={onTags} />}
      {ready && f.view === 'type' && <TypeView f={f} projects={projects} names={names} onTags={onTags} />}
      {ready && f.view === 'graph' && <GraphView f={f} />}
    </div>
  );
}
