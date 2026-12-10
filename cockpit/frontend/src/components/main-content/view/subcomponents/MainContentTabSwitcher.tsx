// Adapted: the views come from lib/pane-views.ts — the session's (its chat) and the plugins switched on — and sit in
// one view button's menu, the chat first (mockup ChatHeaderDesk); with the chat alone there is no button.
// The "+" menu's sessions are the agent picker's (components/agent-picker): a new chat per agent and model.
// The ··· menu holds the rest: main pane, the session's terminal fallback while it is on (lib/terminal-fallback.ts), rename,
// and the desk's tasks card.
// The tools sit 2px apart: view ⌄ · + · ··· · ×.
// Trimmed: additive sub-pane toggles (Files / Source Control), i18n.
import { Fragment, useEffect, useRef, useState } from 'react';
import { ChevronDown, LayoutGrid, ListTree, PanelLeft, Pencil, Plus, SquareTerminal, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { LABEL, Menu, type MenuItem, POPOVER, ROW } from '@/shared/view/ui';
import { CloseTool, MENU_TOOL, TOOL } from '@/components/ui/pane-tools';
import { PANE_VIEW_DEFS, useViewEnabled, type PaneViewDef } from '@/lib/pane-views';
import { useAgentChoice } from '@/components/agent-picker/AgentPicker';
import { newSessionLabel, useProviders } from '@/lib/providers';
import { useTerminalFallback } from '@/lib/terminal-fallback';
import type { PaneView } from '@/stores/usePaneStore';
import type { LLMProvider } from '@/types/app';

type MainContentTabSwitcherProps = {
  paneView: PaneView;
  onSetPaneView: (view: PaneView) => void;
  // Optional pane-close affordance. When provided, an × icon is rendered
  // at the right of the toolbar in the same naked icon style. Undefined
  // hides it (e.g. the last remaining pane).
  onClosePane?: () => void;
  // Cockpit: "+" next to the close action opens a new
  // pane to the right of this one — a session or a plugin, asked via a tiny menu
  // because a session pane starts its agent the moment it mounts.
  // The sessions are a new chat per agent with a chat, and per model it offers;
  // `provider` and `model` are then the chosen ones (model null: the agent's default).
  // An agent without a chat is offered only while the terminal fallback is on, and
  // opens in it (`terminalFallback`).
  onAddPane?: (view: PaneView, provider?: LLMProvider, model?: string | null, terminalFallback?: boolean) => void;
  // This pane is its desk's main pane; the toggle makes it one, or ends that.
  isMainPane?: boolean;
  onToggleMainPane?: () => void;
  // A handoff of the session is under way: why its view can't be switched now.
  switchBlocked?: string | null;
  // Which groups of views it offers: outside a pane none or only the session's own.
  groups?: ReadonlyArray<PaneViewDef['group']>;
  // The session's terminal fallback, while it is on or the pane shows it: the ··· menu's one action.
  fallback?: { label: string; run: () => void } | null;
  // Renames the pane's title (the title itself also renames on a click): offered in the ··· menu.
  onRename?: () => void;
  // The desk's tasks card: whether it shows, and switching it (decision desk-task-panel-and-section-bands).
  tasksCard?: { on: boolean; toggle: () => void };
};

const GROUPS = [
  { group: 'session', title: 'Sessions' },
  { group: 'plugin', title: 'Plugins' },
] as const;

/** A pane's tools at the right of its header row: view ⌄, +, ··· and ×. */
export default function MainContentTabSwitcher({
  paneView,
  onSetPaneView,
  onClosePane,
  onAddPane,
  isMainPane = false,
  onToggleMainPane,
  switchBlocked = null,
  groups = ['session', 'plugin'],
  fallback = null,
  onRename,
  tasksCard,
}: MainContentTabSwitcherProps) {
  const closeLabel = 'Close this pane';
  const addLabel = 'New pane next to this one';
  const [addOpen, setAddOpen] = useState(false);
  const providers = useProviders().data ?? [];
  const fallbackOn = useTerminalFallback();
  // A toolbar without "+" (a task's panel) offers no session: it asks for no model list.
  const agents = useAgentChoice({ models: !!onAddPane }).groups;
  const enabled = useViewEnabled();
  // Mutually exclusive: each view swaps the pane's body.
  const modes = PANE_VIEW_DEFS.filter((mode) => enabled(mode.view) && groups.includes(mode.group));
  // The offered groups that still have a view switched on.
  const shown = GROUPS.filter(({ group }) => modes.some((mode) => mode.group === group));
  type AddItem = { key: string; label: string; icon: LucideIcon | null; view: PaneView; provider?: LLMProvider; model?: string | null; note?: string | null; terminalFallback?: boolean };
  // Sessions: per agent with a chat a new chat with its default model, then one per model it
  // offers, indented under it. While the terminal fallback is on, an agent without a chat too,
  // in the fallback terminal (none today).
  const chatIcon = PANE_VIEW_DEFS.find((mode) => mode.view === 'chat')?.icon ?? null;
  const agentItems: AddItem[] = agents.flatMap((agent) => agent.entries.map((entry, index): AddItem => ({
    key: `chat-${entry.value}`,
    label: index === 0 ? `New ${agent.label} chat` : entry.modelLabel ?? entry.label,
    icon: index === 0 ? chatIcon : null,
    view: 'chat',
    provider: entry.choice.provider as LLMProvider,
    model: entry.choice.model,
    note: index === 0 ? agent.note : null,
  })));
  const fallbackItems: AddItem[] = fallbackOn
    ? providers
      .filter((provider) => provider.version !== null && provider.capabilities?.chat.supported === false)
      .map((provider) => ({ key: `fallback-${provider.id}`, label: `${newSessionLabel(provider)} (terminal fallback)`, icon: SquareTerminal, view: 'chat', provider: provider.id, terminalFallback: true }))
    : [];
  const addItems = (group: PaneViewDef['group']): AddItem[] =>
    group === 'session'
      ? [...agentItems, ...fallbackItems]
      : modes.filter((mode) => mode.group === group).map((mode): AddItem => ({ key: mode.view, label: mode.newLabel, icon: mode.icon, view: mode.view }));
  // The "+" menu leaves out a group with nothing to open (no agent with a chat set up).
  const addGroups = shown.filter(({ group }) => addItems(group).length > 0);
  const addRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!addOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!addRef.current?.contains(event.target as Node)) setAddOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setAddOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [addOpen]);

  // One view button (mockup ChatHeaderDesk): its menu holds the chat on top, then the plugins switched on; the button
  // shows the view the pane is in (the chat as a grid of views).
  const current = modes.find((mode) => mode.view === paneView);
  const ViewIcon = current && current.view !== 'chat' ? current.icon : LayoutGrid;
  const viewItems: MenuItem[] = modes.map((mode) => ({
    label: mode.view === 'chat' && paneView !== 'chat' ? 'Back to chat' : mode.label,
    icon: mode.icon,
    checked: mode.view === paneView,
    disabled: mode.view !== paneView && !!switchBlocked && mode.group === 'session',
    onSelect: () => { if (mode.view !== paneView) onSetPaneView(mode.view); },
  }));
  // The rest of the pane's actions: main pane, the terminal fallback, rename.
  const moreItems: MenuItem[] = [
    ...(onToggleMainPane ? [{ label: isMainPane ? 'Back to the even grid' : 'Make main pane', icon: PanelLeft, onSelect: onToggleMainPane }] : []),
    ...(fallback ? [{ label: fallback.label, icon: SquareTerminal, onSelect: fallback.run }] : []),
    ...(onRename ? [{ label: 'Rename', icon: Pencil, onSelect: onRename }] : []),
    ...(tasksCard ? [{ label: tasksCard.on ? 'Hide tasks card' : 'Show tasks card', icon: ListTree, onSelect: tasksCard.toggle }] : []),
  ];

  return (
    <div className="flex items-center gap-0.5">
      {modes.length > 1 && (
        <Menu label={switchBlocked && paneView !== 'chat' ? `Switch view (${switchBlocked})` : 'Switch view'} items={viewItems}
          className={cn(MENU_TOOL, 'size-auto h-(--size-tab) w-auto gap-0.5 px-1.5', paneView !== 'chat' && 'bg-foreground/8 text-foreground')}>
          <span className="flex items-center gap-0.5">
            <ViewIcon aria-hidden className="size-4" strokeWidth={1.8} />
            <ChevronDown aria-hidden className="size-3" />
          </span>
        </Menu>
      )}

      {onAddPane && (
        <div ref={addRef} className="relative">
          {/* No hover tooltip: it covered the menu's first item. */}
          <button
            type="button"
            onClick={() => setAddOpen((open) => !open)}
            aria-label={addLabel}
            aria-haspopup="menu"
            aria-expanded={addOpen}
            className={cn(TOOL, addOpen && 'bg-(--color-v2-selected) text-foreground')}
          >
            <Plus aria-hidden className="size-4" strokeWidth={1.8} />
          </button>
          {addOpen && (
            <div
              role="menu"
              className={cn(POPOVER, 'absolute top-full right-0 mt-1 max-h-80 min-w-(--size-menu-min) overflow-y-auto')}
            >
              {addGroups.map(({ group, title }, index) => (
                <Fragment key={group}>
                  <div className={cn(LABEL, 'px-2 pb-0.5', index > 0 ? 'mt-1 border-t border-border pt-1.5' : 'pt-1')}>
                    {title}
                  </div>
                  {addItems(group).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="menuitem"
                      onClick={() => { setAddOpen(false); onAddPane(item.view, item.provider, item.model, item.terminalFallback); }}
                      className={cn(ROW, 'py-1 whitespace-nowrap', !item.icon && 'pl-7.5 text-ui text-muted-foreground hover:text-foreground')}
                    >
                      {item.icon && <item.icon aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.8} />}
                      {item.label}
                      {item.note && <span className="text-ui text-muted-foreground">· {item.note}</span>}
                    </button>
                  ))}
                </Fragment>
              ))}
            </div>
          )}
        </div>
      )}

      {moreItems.length > 0 && <Menu label="More pane actions" items={moreItems} className={MENU_TOOL} />}

      {onClosePane && <CloseTool label={closeLabel} onClick={onClosePane} pane />}
    </div>
  );
}
