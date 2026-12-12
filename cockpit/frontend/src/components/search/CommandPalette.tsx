// Cmd/Ctrl+K, the search window: tasks, missions, files and the brain in one list, with the picked task and its chat
// beside it (SearchDetail), so a task is read and answered here and no pane moves unless the desk button is clicked.
// It also runs actions, switches the active pane's view and opens Settings tabs. On a narrow screen the list and the
// picked task are two screens. Filtering and ordering happen here; cmdk only handles highlight + keys, on the list
// alone: the detail is its sibling, so arrows and Enter in a chat stay the chat's.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ChevronRight,
  Brain,
  Clock,
  FileDiff,
  Flag,
  FolderGit2,
  MessageSquare,
  NotebookPen,
  Settings as SettingsIcon,
  SquareTerminal,
  SunMoon,
  X,
  type LucideIcon,
  Inbox,
  Keyboard,
  LayoutGrid,
  ListChecks,
  FileCode,
  FileText,
  Image as ImageIcon,
  Sheet,
} from 'lucide-react';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  BUTTON,
  Dialog,
  DialogContent,
  DialogTitle,
  PhoneLayer,
} from '@/shared/view/ui';
import { LIGHT_ONLY, useTheme } from '@/contexts/ThemeContext';
import { useViewEnabled } from '@/lib/pane-views';
import { useList } from '@/lib/queries';
import { useEngramPanel } from '@/lib/engram-panel';
import type { Engram, EngramStatus } from '@/lib/types';
import { activateDesk, closeTerminalFallback, openTerminalFallback, useActivePane, useDesks, type PaneView } from '@/stores/usePaneStore';
import { useTerminalFallback } from '@/lib/terminal-fallback';
import { useAllSessions } from '@/components/sidebar/useAllSessions';
import { typeLabel } from '@/components/media/file-refs';
import { useRecentFiles, type RecentFile } from '@/components/media/files';
import { focusReply, showReply } from '@/components/task-board/TaskPanel';
import { deskActions, REPLY_FOCUS_MS, showTaskSpace, useBoardNow, useTaskPanelActions } from '@/components/task-board/useTaskPanelActions';
import { taskState } from '@/components/tasks-card/taskTree';
import { StateIcon } from '@/components/task-tree/StateIcon';
import { useSideBySide } from '@/hooks/useCompactLayout';
import { projectNameOf, searchTasks } from '@/lib/open-task';
import { missionOfFile, missionRows, resolvePick, type SearchFilter } from '@/lib/search-modal';
import { type Board, type BoardTask, CLOSED_STATUSES, readable, taskName, useTaskBoard } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { clearSearchPick, getSearchModal, pickSearchFile, pickSearchTask, type SearchPick, setSearchChat, useSearchModal } from '@/stores/useSearchModalStore';
import { deskOrigin, offerOnDesk, SEARCH_CLOSE_EVENT, startOnDesk, TASK_SEARCH_EVENT } from './openTask';
import { SearchDetail } from './SearchDetail';
import { CloseTool } from '@/components/ui/pane-tools';
import { paneSpaceKey, useSpaces } from '@/stores/useSpaceStore';
import { setTopView } from '@/stores/useTopViewStore';
import { keysHint, MOD, orderedDesks, setShortcutSheet, SHORTCUTS } from '@/components/top-bar/shortcuts';
import { openTaskView } from '@/components/top-bar/useCockpitShortcuts';
import { SETTINGS_MAIN_TABS } from '@/components/settings/constants/constants';
import { preview } from '@/components/engram-row';
import { TypeBadge } from '@/shared/view/ui/EngramType';

import { detectMac, matchesWords, queryWords } from './paletteSearch';
import { formatInZone } from '@/lib/time-zone';

interface CommandPaletteProps {
  onOpenSettings: (tab?: string) => void;
  onShowView?: (view: PaneView) => void;
}

const ROOT_PLACEHOLDER = 'Search tasks, missions, files';

const ROOT_LIMIT = 5;
const ROOT_SEARCH_LIMIT = 8;
const SEARCH_MIN_CHARS = 2;
const BRAIN_DEBOUNCE_MS = 200;
const BRAIN_LIMIT = 8;
const HIDDEN_ENGRAM_STATUSES: ReadonlySet<EngramStatus> = new Set(['superseded', 'invalidated']);

const NAV_ENTRIES: ReadonlyArray<{ label: string; keywords: string; icon: LucideIcon; view: PaneView }> = [
  { label: 'Go to Chat', keywords: 'chat session conversation agent claude codex qwen', icon: MessageSquare, view: 'chat' },
  { label: 'Go to Brain', keywords: 'brain engrams timeline graph', icon: Brain, view: 'brain' },
  { label: 'Go to Notes', keywords: 'note notes todo checklist', icon: NotebookPen, view: 'note' },
  { label: 'Go to Worktrees', keywords: 'worktrees worktree branch git ports', icon: FolderGit2, view: 'worktrees' },
  { label: 'Go to Repository', keywords: 'repository repo changes diff code files commits review git', icon: FileDiff, view: 'repository' },
  { label: 'Go to Time', keywords: 'time tracking clock hours work timesheet', icon: Clock, view: 'time' },
  { label: 'Go to Shell', keywords: 'shell terminal console zsh bash command line', icon: SquareTerminal, view: 'shell' },
];

const IS_MAC = detectMac();
/** Below md every target of the list is a full touch target. */
const TOUCH = 'max-md:min-h-(--target-touch)';
const CHIP_X = 'inline-flex size-(--target-min) max-md:size-(--target-touch) shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-(--focus-offset) focus-visible:outline-ring';

const FILE_ICONS = { csv: Sheet, image: ImageIcon, pdf: FileText, markdown: FileCode } as const;

function FileKindIcon({ kind }: { kind: RecentFile['kind'] }) {
  const Icon = FILE_ICONS[kind] ?? FileText;
  return <Icon className="size-4" aria-hidden />;
}

function PaletteRow({
  value,
  onSelect,
  icon,
  label,
  muted = false,
  aside,
}: {
  value: string;
  onSelect: () => void;
  icon: ReactNode;
  label: string;
  muted?: boolean;
  aside?: ReactNode;
}) {
  return (
    <CommandItem value={value} onSelect={onSelect}>
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
      <span className={muted ? 'min-w-0 flex-1 truncate text-muted-foreground' : 'min-w-0 flex-1 truncate'}>
        {label}
      </span>
      {aside}
    </CommandItem>
  );
}

const ENDED: Record<string, string> = { resolved: 'Done', invalidated: 'Dropped', superseded: 'Replaced' };
const closedDay = (iso: string | null | undefined) => (iso ? formatInZone(iso, { day: 'numeric', month: 'short' }) : '');

const taskValue = (task: { spaceId: string; id: string }) => `task ${task.spaceId} ${task.id}`;
const fileValue = (path: string) => `file ${path}`;
/** The list row of the pick, which the highlight starts on and which is marked as shown beside the list. */
const pickValue = (pick: SearchPick | null) => (!pick ? '' : pick.kind === 'file' ? fileValue(pick.path) : taskValue({ spaceId: pick.spaceId, id: pick.taskId }));

/** Enter on a button inside the list's keyboard scope presses that button, not the highlighted row. */
const ownEnter = (event: KeyboardEvent) => { if (event.key === 'Enter') event.stopPropagation(); };

/** A row of two lines: a name, and under it what tells it apart. */
function SearchRow({ value, onSelect, icon, label, sub, current = false, muted = false }: {
  value: string;
  onSelect: () => void;
  icon: ReactNode;
  label: string;
  sub?: string | null;
  /** It is what shows beside the list. */
  current?: boolean;
  muted?: boolean;
}) {
  return (
    <CommandItem value={value} onSelect={onSelect} aria-current={current ? 'true' : undefined} className="items-start py-1.5 aria-[current=true]:bg-(--color-v2-selected)">
      <span className="flex h-(--target-min) shrink-0 items-center text-muted-foreground">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate font-medium', muted && 'text-muted-foreground')}>{label}</span>
        {sub && <span className="truncate text-caption text-muted-foreground">{sub}</span>}
      </span>
    </CommandItem>
  );
}

function TaskRow({ task, board, current, onSelect }: { task: BoardTask; board: Board; current: boolean; onSelect: () => void }) {
  const state = taskState(task);
  const closed = CLOSED_STATUSES.has(task.status);
  const how = closed ? `${ENDED[task.status]} ${closedDay(task.closedAt)}`.trim() : state.label;
  return (
    <SearchRow value={taskValue(task)} onSelect={onSelect} current={current} muted={closed} icon={<StateIcon kind={state.icon} />}
      label={taskName(task)} sub={[projectNameOf(board, task), how, closed ? task.outcome : null].filter(Boolean).join(' · ')} />
  );
}

function AsideText({ children }: { children: ReactNode }) {
  return <span className="max-w-48 shrink-0 truncate text-caption text-muted-foreground">{children}</span>;
}

export default function CommandPalette({ onOpenSettings, onShowView }: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [heldBrain, setHeldBrain] = useState<Engram[] | null>(null);
  const [filter, setFilter] = useState<SearchFilter>(null);
  /** The row cmdk highlights: it starts on the pick, and follows a task opened from the shown task's tree. */
  const [highlight, setHighlight] = useState('');

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const chatRef = useRef<HTMLElement>(null);
  const replyFocus = useRef<number | undefined>(undefined);
  const narrow = !useSideBySide();
  /** Where the user was when the window opened: a pick of another space's task switches to it. */
  const [origin, setOrigin] = useState(deskOrigin);
  /** The window just opened: the search input takes the focus once. */
  const focusSearch = useRef(false);

  const { toggleDarkMode } = useTheme();
  const desks = useDesks();
  const spaces = useSpaces();
  const viewEnabled = useViewEnabled();
  const engramPanel = useEngramPanel();

  const query = search.trim();
  const words = useMemo(() => queryWords(query), [query]);
  const searchMode = query.length >= SEARCH_MIN_CHARS;
  const rootLimit = searchMode ? ROOT_SEARCH_LIMIT : ROOT_LIMIT;

  const resetState = useCallback(() => {
    window.clearTimeout(replyFocus.current);
    setSearch('');
    setFilter(null);
  }, []);
  useEffect(() => () => window.clearTimeout(replyFocus.current), []);

  const show = useCallback((narrowTo: SearchFilter) => {
    resetState();
    setOrigin(deskOrigin());
    focusSearch.current = true;
    setFilter(narrowTo);
    setHighlight(pickValue(getSearchModal().pick));
    setOpen(true);
  }, [resetState]);

  // Opened from the nav's Search, the tasks card's Open task… or its "more open tasks in …" link.
  useEffect(() => {
    const onOpen = (event: Event) => { show((event as CustomEvent<{ filter: SearchFilter }>).detail.filter); };
    window.addEventListener(TASK_SEARCH_EVENT, onOpen);
    return () => window.removeEventListener(TASK_SEARCH_EVENT, onOpen);
  }, [show]);

  const closePalette = useCallback(() => {
    setOpen(false);
    resetState();
  }, [resetState]);

  useEffect(() => {
    window.addEventListener(SEARCH_CLOSE_EVENT, closePalette);
    return () => window.removeEventListener(SEARCH_CLOSE_EVENT, closePalette);
  }, [closePalette]);

  // Global shortcut, capture phase so a focused terminal cannot swallow it.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const modifier = IS_MAC ? event.metaKey : event.ctrlKey;
      if (!modifier || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (open) closePalette(); else show(null);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, show, closePalette]);

  // ── The board and the pick ──────────────────────────────────────────
  const { data: board, error, refetch } = useTaskBoard();
  const { sessions: liveSessions } = useAllSessions(open);
  const { data: recentFiles } = useRecentFiles(open);
  const { pick } = useSearchModal();
  const pickedTask = pick?.kind === 'task' && board ? resolvePick(pick, board) : null;
  const pickedFile = pick?.kind === 'file' ? recentFiles?.find((f) => f.path === pick.path) ?? null : null;
  const picked = pickValue(pick);
  // On a narrow screen the picked one is a screen over the list.
  const detailInFront = narrow && Boolean(pickedTask ?? pickedFile);

  // The search input gets the focus on open, so ⌘K-then-type never goes to an agent; going back to the list on a
  // narrow screen leaves it alone, where focusing it would raise the keyboard. With a pick in front the list can't
  // take the focus: the detail does. Scheduled after the dialog's own first-focusable focus, which would otherwise
  // pick a button.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      if (detailInFront) detailRef.current?.focus();
      else if (focusSearch.current) inputRef.current?.focus();
      focusSearch.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, detailInFront]);

  // A shown task of another space: its journal and chat load from that space, also when the pick was kept.
  const shownSpaceId = open ? pickedTask?.spaceId ?? null : null;
  useEffect(() => { if (shownSpaceId) showTaskSpace({ spaceId: shownSpaceId }, spaces); }, [shownSpaceId, spaces]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, picked]);

  // An engram opened from here shows in the drawer under the window.
  const seenEngram = useRef(engramPanel.openedId);
  useEffect(() => {
    if (seenEngram.current === engramPanel.openedId) return;
    seenEngram.current = engramPanel.openedId;
    if (engramPanel.openedId) closePalette();
  }, [engramPanel.openedId, closePalette]);

  // The highlight is on a listed row: a kept pick may have none (closed, past the first rows, gone), and Enter would
  // do nothing. Then it is the first row's.
  useEffect(() => {
    if (!open) return;
    const rows = Array.from(listRef.current?.querySelectorAll('[cmdk-item]') ?? []);
    const first = rows[0]?.getAttribute('data-value');
    if (first && !rows.some((row) => row.getAttribute('data-value') === highlight)) setHighlight(first);
  });

  const now = useBoardNow(board, open);
  const reply = useMemo(() => ({ focus: () => focusReply(chatRef), show: () => showReply(chatRef, setSearchChat) }), []);
  const { panelProps, acting, keepDialog } = useTaskPanelActions({ board, refetch, say: offerOnDesk, reply, phone: narrow });

  const pickTask = (task: BoardTask) => {
    window.clearTimeout(replyFocus.current);
    showTaskSpace(task, spaces);
    pickSearchTask(task);
    setHighlight(taskValue(task));
    // The cursor goes into its chat; not on a narrow screen, where the keyboard would cover it. The search's focus on
    // open is then void: its frame can still be pending on a slow machine and would take the cursor back.
    if (!narrow) {
      focusSearch.current = false;
      replyFocus.current = window.setTimeout(reply.focus, REPLY_FOCUS_MS);
    }
  };
  const pickFile = (file: RecentFile) => {
    window.clearTimeout(replyFocus.current);
    pickSearchFile(file.path);
    setHighlight(fileValue(file.path));
  };
  const showDesk = () => { closePalette(); setTopView('desks'); };
  const desk = {
    ...deskActions(desks, offerOnDesk, showDesk),
    start: (task: BoardTask) => {
      showTaskSpace(task, spaces);
      void startOnDesk(task, origin);
      showDesk();
    },
  };

  const handleOpenChange = useCallback((next: boolean) => { if (next) setOpen(true); else closePalette(); }, [closePalette]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Backspace' || search !== '' || !filter) return;
    event.preventDefault();
    setFilter(null);
  };

  const run = (action: () => void) => {
    closePalette();
    action();
  };

  // ── Brain search ────────────────────────────────────────────────────
  const brainActive = open && !filter && searchMode;
  if (!brainActive && debouncedQuery !== '') setDebouncedQuery('');

  useEffect(() => {
    if (!brainActive) return;
    const timer = window.setTimeout(() => setDebouncedQuery(query), BRAIN_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [brainActive, query]);

  const brainEnabled = brainActive && debouncedQuery.length >= SEARCH_MIN_CHARS;
  const brainList = useList({ search: debouncedQuery, limit: BRAIN_LIMIT }, brainEnabled);
  const freshBrain = brainEnabled ? brainList.data?.engrams : undefined;

  // Remember the last result set so it stays on screen while the next one loads.
  if (freshBrain && freshBrain !== heldBrain) setHeldBrain(freshBrain);
  if (!brainActive && heldBrain !== null) setHeldBrain(null);

  const brainLoading = brainActive && (query !== debouncedQuery || (brainEnabled && brainList.isFetching));
  const brainSource = freshBrain ?? (brainLoading ? heldBrain : null) ?? [];
  const brainRows = brainActive ? brainSource.filter((e) => !HIDDEN_ENGRAM_STATUSES.has(e.status)) : [];

  // ── Files the chats named ───────────────────────────────────────────
  const matchingFiles = useMemo(
    () => (recentFiles ?? [])
      .filter((f) => {
        if (filter?.kind !== 'mission') return true;
        const mission = board ? missionOfFile(f, board) : null;
        return mission?.spaceId === filter.spaceId && mission.id === filter.id;
      })
      .filter((f) => matchesWords(words, f.name, f.path, f.sessionTitle)),
    [recentFiles, words, filter, board],
  );
  const shownFiles = matchingFiles.slice(0, rootLimit);

  // ── Tasks and missions ──────────────────────────────────────────────
  const taskGroups = useMemo(
    () => (board ? searchTasks(board, query, filter?.kind === 'mission' ? { mission: filter } : {}) : []),
    [board, query, filter],
  );
  const taskLimit = filter ? Infinity : rootLimit;
  const shownTaskGroups = taskGroups.map((g) => ({ ...g, tasks: g.tasks.slice(0, taskLimit) }));
  const taskCount = taskGroups.reduce((n, g) => n + g.tasks.length, 0);
  const taskBrowseLabel = !filter && taskCount > shownTaskGroups.reduce((n, g) => n + g.tasks.length, 0) ? `All ${taskCount} tasks…` : null;
  const shownMissions = !filter && board ? missionRows(board, words).slice(0, rootLimit) : [];
  const filterLabel = !filter ? null : filter.kind === 'tasks' ? 'Tasks' : board?.projects.find((p) => p.spaceId === filter.spaceId && p.id === filter.id)?.name ?? readable(filter.id);

  // The hidden terminal fallback (Settings › Advanced) for the session in the active pane, while it is on.
  const fallbackOn = useTerminalFallback();
  const activePane = useActivePane();
  const activeSessionPane = activePane?.paneView === 'chat' && activePane.sessionId && activePane.projectId ? activePane : null;

  // ── Actions / Navigate / Settings (root only) ───────────────────────
  type ActionEntry = { label: string; icon: LucideIcon; hint?: string; onSelect: () => void };
  const actions: ActionEntry[] = [];
  const root = !filter;
  if (root) {
    if (activeSessionPane?.terminalFallback) {
      const paneId = activeSessionPane.id;
      actions.push({ label: 'Back to chat', icon: MessageSquare, onSelect: () => run(() => { setTopView('desks'); closeTerminalFallback(paneId); }) });
    } else if (activeSessionPane && fallbackOn) {
      const paneId = activeSessionPane.id;
      actions.push({ label: 'Open in terminal (fallback)', icon: SquareTerminal, onSelect: () => run(() => { setTopView('desks'); openTerminalFallback(paneId); }) });
    }
    // Every shortcut is here too, with its keys (top-bar/shortcuts.ts).
    const hint = (label: string) => keysHint(SHORTCUTS.find((s) => s.label === label)?.keys ?? []);
    actions.push(
      { label: 'Open the Inbox', icon: Inbox, hint: hint('Open the Inbox from anywhere'), onSelect: () => run(() => openTaskView('inbox')) },
      { label: 'Tasks: Inbox', icon: ListChecks, hint: hint('Inbox'), onSelect: () => run(() => openTaskView('inbox')) },
      { label: 'Tasks: Mine', icon: ListChecks, hint: hint('Mine'), onSelect: () => run(() => openTaskView('mine')) },
      { label: 'Tasks: Team', icon: ListChecks, hint: hint('Team'), onSelect: () => run(() => openTaskView('team')) },
      { label: 'Tasks: Routines', icon: ListChecks, hint: hint('Routines'), onSelect: () => run(() => openTaskView('routines')) },
      { label: 'Open settings', icon: SettingsIcon, hint: hint('Settings'), onSelect: () => run(() => onOpenSettings()) },
      { label: 'Keyboard shortcuts', icon: Keyboard, hint: hint('This list of shortcuts'), onSelect: () => run(() => setShortcutSheet(true)) },
    );
    // No theme switch while the cockpit is light only: it would flip a mode nobody sees.
    if (!LIGHT_ONLY) actions.push({ label: 'Toggle theme', icon: SunMoon, onSelect: () => run(toggleDarkMode) });
    orderedDesks(desks, spaces).forEach((desk, i) => {
      const space = spaces.find((sp) => paneSpaceKey(sp) === desk.spaceId);
      actions.push({
        label: `Go to ${space ? `${space.name} · ` : ''}${desk.name}`,
        icon: LayoutGrid,
        hint: i < 9 ? `${MOD} ${i + 1}` : undefined,
        onSelect: () => run(() => { setTopView('desks'); activateDesk(desk.id); }),
      });
    });
  }
  const shownActions = actions.filter((a) => matchesWords(words, a.label));
  const shownNav = root ? NAV_ENTRIES.filter((n) => viewEnabled(n.view) && matchesWords(words, n.label, n.keywords)) : [];
  const shownSettings =
    root ? SETTINGS_MAIN_TABS.filter((t) => matchesWords(words, 'Settings', t.label, t.keywords)) : [];

  const list = (
    <div ref={listRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Command label="Search" shouldFilter={false} value={highlight} onValueChange={setHighlight} onKeyDown={handleKeyDown} className="min-h-0 flex-1">
        <CommandInput
          ref={inputRef}
          value={search}
          onValueChange={setSearch}
          placeholder={ROOT_PLACEHOLDER}
          // Below 16px iOS zooms the page when a field takes the focus.
          className="max-md:text-(length:--text-field-touch) pointer-coarse:text-(length:--text-field-touch)"
          trailing={narrow
            ? <span onKeyDown={ownEnter}><CloseTool label="Close" onClick={closePalette} /></span>
            : <kbd className="rounded border border-border px-1 font-code text-caption text-muted-foreground">esc</kbd>}
        />
        {filterLabel && (
          <div className="flex px-3 pt-2">
            <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-muted pr-0.5 pl-2.5 text-caption font-medium text-foreground">
              <span className="truncate">{filterLabel}</span>
              <button type="button" aria-label={`Remove filter ${filterLabel}`} onClick={() => { setFilter(null); inputRef.current?.focus(); }} onKeyDown={ownEnter} className={CHIP_X}>
                <X aria-hidden className="size-3" />
              </button>
            </span>
          </div>
        )}
        <CommandList className="min-h-0 flex-1">
          {!board && !error && <p className="m-0 py-6 text-center text-body text-muted-foreground">Loading tasks…</p>}
          {board && !brainLoading && <CommandEmpty>{filter?.kind === 'tasks' ? 'No task matches. New tasks come from a chat or the New task bar.' : 'No results found.'}</CommandEmpty>}

          {board && shownTaskGroups.map((group) => (
            <CommandGroup key={group.name} heading={group.name}>
              {group.tasks.map((task) => <TaskRow key={`${task.spaceId}:${task.id}`} task={task} board={board} current={picked === taskValue(task)} onSelect={() => pickTask(task)} />)}
            </CommandGroup>
          ))}
          {taskBrowseLabel && (
            <CommandGroup>
              <PaletteRow value={taskBrowseLabel} onSelect={() => setFilter({ kind: 'tasks' })} icon={<ChevronRight className="size-4" />} label={taskBrowseLabel} muted />
            </CommandGroup>
          )}

          {shownMissions.length > 0 && (
            <CommandGroup heading="Missions">
              {shownMissions.map((mission) => (
                <SearchRow key={`${mission.spaceId}:${mission.id}`} value={`mission ${mission.spaceId} ${mission.id}`} icon={<Flag className="size-4" aria-hidden />}
                  label={mission.name} sub={mission.openText} onSelect={() => { setFilter({ kind: 'mission', spaceId: mission.spaceId, id: mission.id }); setSearch(''); }} />
              ))}
            </CommandGroup>
          )}

          {shownFiles.length > 0 && (
            <CommandGroup heading="Files">
              {shownFiles.map((file) => (
                <SearchRow key={file.path} value={fileValue(file.path)} current={picked === fileValue(file.path)} onSelect={() => pickFile(file)} icon={<FileKindIcon kind={file.kind} />}
                  label={file.name} sub={`${typeLabel(file.path).toUpperCase()} · from ${file.sessionTitle}`} />
              ))}
            </CommandGroup>
          )}

          {brainRows.length > 0 && (
            <CommandGroup heading="Brain">
              {brainRows.map((engram) => {
                const line = preview(engram);
                return (
                  <CommandItem
                    key={engram.id}
                    value={`${line} ${engram.id}`}
                    onSelect={() => {
                      const siblings = brainRows.map((e) => e.id);
                      run(() => engramPanel.open(engram.id, siblings));
                    }}
                  >
                    <span className="shrink-0">
                      <TypeBadge type={engram.type} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{line}</span>
                    <AsideText>{engram.scope}</AsideText>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          )}

          {shownActions.length > 0 && (
            <CommandGroup heading="Actions">
              {shownActions.map((action) => {
                const Icon = action.icon;
                return (
                  <PaletteRow
                    key={action.label}
                    value={action.label}
                    onSelect={action.onSelect}
                    icon={<Icon className="size-4" />}
                    label={action.label}
                    aside={
                      action.hint ? (
                        <span className="shrink-0 font-code text-caption text-muted-foreground">{action.hint}</span>
                      ) : undefined
                    }
                  />
                );
              })}
            </CommandGroup>
          )}

          {shownNav.length > 0 && (
            <CommandGroup heading="Navigate">
              {shownNav.map((entry) => {
                const Icon = entry.icon;
                return (
                  <PaletteRow
                    key={entry.view}
                    value={`${entry.label} ${entry.keywords}`}
                    onSelect={() => run(() => onShowView?.(entry.view))}
                    icon={<Icon className="size-4" />}
                    label={entry.label}
                  />
                );
              })}
            </CommandGroup>
          )}

          {shownSettings.length > 0 && (
            <CommandGroup heading="Settings">
              {shownSettings.map((tab) => {
                const Icon = tab.icon;
                return (
                  <PaletteRow
                    key={tab.id}
                    value={`Settings ${tab.label} ${tab.keywords}`}
                    onSelect={() => run(() => onOpenSettings(tab.id))}
                    icon={<Icon className="size-4" />}
                    label={`Settings: ${tab.label}`}
                  />
                );
              })}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
      {error && !board && (
        <p role="alert" className="m-0 flex flex-col items-start gap-2 p-4 text-body text-muted-foreground">
          <span>{error.message}</span>
          <button type="button" className={cn(BUTTON, TOUCH)} onClick={() => void refetch()}>Try again</button>
        </p>
      )}
    </div>
  );
  const detail = (
    <SearchDetail
      board={board}
      task={pickedTask}
      file={pickedFile}
      openedAt={pick?.kind === 'task' ? pick.openedAt : 0}
      now={now}
      sessions={liveSessions ?? []}
      sessionsLoaded={liveSessions !== null && liveSessions !== undefined}
      spaces={spaces}
      desk={desk}
      actions={panelProps}
      acting={pickedTask ? acting.has(pickedTask.id) : false}
      chatRef={chatRef}
      narrow={narrow}
      onOpenTask={pickTask}
      onBack={clearSearchPick}
      onClose={closePalette}
    />
  );

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent aria-label="Search" size={narrow ? 'fullscreen' : 'window'}>
          <DialogTitle>Search</DialogTitle>
          {narrow ? (
            <div className="flex h-full min-h-0 flex-col bg-card pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
              <div className="relative flex min-h-0 flex-1">
                <PhoneLayer shown={!detailInFront}>{list}</PhoneLayer>
                {detailInFront && (
                  <PhoneLayer shown>
                    <div ref={detailRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">{detail}</div>
                  </PhoneLayer>
                )}
              </div>
            </div>
          ) : (
            <div className="grid h-full min-h-0 grid-cols-[var(--container-window-list)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
              <div className="flex min-h-0 min-w-0 flex-col border-r border-border">{list}</div>
              <div className="flex min-h-0 min-w-0 flex-col">{detail}</div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {/* Beside the window, not in it: a close the host asks about is asked also after the window was closed. */}
      {keepDialog}
    </>
  );
}
