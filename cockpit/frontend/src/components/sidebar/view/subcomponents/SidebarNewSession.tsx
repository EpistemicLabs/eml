import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Bot, Brain, ChevronDown, Folder, Plus, X } from 'lucide-react';

import { AgentPicker, useAgentChoice } from '@/components/agent-picker/AgentPicker';
import { queueChatStart } from '@/components/chat/chat-start';
import { SPACE_HEADER } from '@/lib/space-fetch';
import { SESSIONS_CHANGED_EVENT } from '@/lib/session-actions';
import { cn } from '@/lib/utils';
import { installedApp, MOD, modHeld } from '@/components/top-bar/shortcuts';
import { FIELD, FOCUS } from '@/shared/view/ui';
import { newCliSessionId, openSessionInSpace, useActiveSpaceId } from '@/stores/usePaneStore';
import { paneSpaceKey, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import type { LLMProvider, Project } from '@/types/app';

const LAST_PROJECT_KEY = 'cockpit-new-session-project';

// Phone: text at the size iOS does not zoom into; from md on, the sidebar's own size.
const PICK = cn(FIELD, 'min-h-(--target-min) rounded-md px-2 text-(length:--text-field-touch) select-text md:text-ui');
const ACTION = cn('min-h-(--target-min) rounded-md px-2 text-ui font-medium text-foreground transition-colors duration-(--duration-fast) disabled:cursor-not-allowed disabled:text-muted-foreground', FOCUS);

/** A select with what it picks shown as an icon, in the panel's own style. */
function PickField({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center">{icon}</span>
      {children}
      <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-2 size-3 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}


function readLastProject(spaceId: string): string | null {
  try { return localStorage.getItem(`${LAST_PROJECT_KEY}:${spaceId}`); } catch { return null; }
}

function writeLastProject(spaceId: string, projectId: string): void {
  try { localStorage.setItem(`${LAST_PROJECT_KEY}:${spaceId}`, projectId); } catch { /* non-fatal */ }
}

/**
 * Start a session by hand, from any view: the space you're in, the project you used
 * last, the agent and model in the picker (components/agent-picker). Without a prompt it
 * opens a new chat in a pane; with one it runs on the host, in a pane or in the background.
 */
export function SidebarNewSession({ onError, defaultOpen = false, onClose, initialPrompt = '' }: {
  onError: (message: string) => void;
  /** Text the prompt starts with (the Brain's "Ask an agent to check this" names the entry). */
  initialPrompt?: string;
  /** Start with the form open (the new interface's New task window holds it). */
  defaultOpen?: boolean;
  /** Called when the form closes: cancelled, Escape, or the session started. */
  onClose?: () => void;
}) {
  const spaces = useSpaces();
  const openKey = useActiveSpaceId();
  const [open, setOpen] = useState(defaultOpen);
  // ⌘/Ctrl N opens it where the cockpit runs as an installed app; a browser tab keeps the key for
  // a new window and never hands it to the page, so there the hint stays away.
  const newSessionKey = installedApp() ? `${MOD}N` : null;
  useEffect(() => {
    if (!newSessionKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'n') return;
      e.preventDefault();
      setOpen(true);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [newSessionKey]);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [prompt, setPrompt] = useState(initialPrompt);
  const [starting, setStarting] = useState(false);
  const agents = useAgentChoice();
  const panelRef = useRef<HTMLDivElement>(null);

  const space: SpaceInfo | undefined = spaces.find((candidate) => candidate.id === spaceId)
    ?? spaces.find((candidate) => paneSpaceKey(candidate) === openKey)
    ?? spaces[0];

  useEffect(() => {
    if (!open || !space) return;
    let current = true;
    void fetch('/api/projects', { headers: { [SPACE_HEADER]: space.id } })
      .then((response) => (response.ok ? response.json() : { projects: [] }))
      .then((body: { projects?: Project[] }) => {
        if (!current) return;
        const list = (body.projects ?? []).filter((project) => !project.hidden && project.brainStatus !== 'archived');
        setProjects(list);
        const last = readLastProject(space.id);
        setProjectId(list.some((project) => project.projectId === last) ? last ?? '' : list[0]?.projectId ?? '');
      })
      .catch(() => { /* host unreachable: the list stays empty */ });
    return () => { current = false; };
  }, [open, space]);

  const close = () => { setOpen(false); setPrompt(''); setSpaceId(null); onClose?.(); };

  const run = async (background: boolean) => {
    if (!space || !projectId) return;
    writeLastProject(space.id, projectId);
    const text = prompt.trim();
    const key = paneSpaceKey(space);
    const choice = agents.choice;
    if (!text) {
      if (choice) {
        // A new chat of the chosen agent: its id minted here, so its model waits for the chat's socket.
        const sessionId = newCliSessionId();
        queueChatStart(sessionId, { provider: choice.provider, prompt: null, model: choice.model });
        openSessionInSpace(key, { surface: 'session', projectId, sessionId, provider: choice.provider as LLMProvider });
      } else openSessionInSpace(key, { surface: 'session', projectId });
      close();
      return;
    }
    setStarting(true);
    try {
      const response = await fetch('/api/sessions/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, prompt: text, spaceId: space.main ? undefined : space.id, ...(choice ? { provider: choice.provider, model: choice.model } : {}) }),
      });
      const body = (await response.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
      if (!response.ok || !body?.id) {
        onError(body?.error?.message ?? 'The session could not start.');
        return;
      }
      if (!background) openSessionInSpace(key, { surface: 'session', projectId, sessionId: body.id });
      window.dispatchEvent(new CustomEvent(SESSIONS_CHANGED_EVENT));
      close();
    } catch {
      onError('The cockpit host did not answer. Try again.');
    } finally {
      setStarting(false);
    }
  };

  if (!open) {
    return (
      <div className="flex-shrink-0 px-3 pb-3">
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={newSessionKey ? `New session (${newSessionKey})` : 'New session'}
          className={cn('flex min-h-(--target-touch) w-full items-center gap-3 rounded-xl border border-border bg-card px-2.5 text-body font-semibold text-foreground shadow-card transition-colors duration-(--duration-fast) hover:bg-muted', FOCUS)}
        >
          <span aria-hidden className="grid size-6 flex-shrink-0 place-items-center rounded-md bg-foreground text-background">
            <Plus className="size-4" />
          </span>
          <span className="flex-1 text-left">New session</span>
          {newSessionKey && <kbd className="font-sans text-caption font-semibold text-muted-foreground">{newSessionKey}</kbd>}
        </button>
      </div>
    );
  }

  return (
    <div className="flex-shrink-0 px-2 pb-2">
      <div
        ref={panelRef}
        data-active
        className="space-y-1.5 rounded-xl border border-border bg-card p-2 shadow-card"
        onKeyDown={(event) => { if (event.key === 'Escape') close(); }}
      >
        <div className="flex items-center justify-between pl-0.5">
          <span className="text-ui font-semibold text-foreground">New session</span>
          <button
            type="button"
            aria-label="Cancel"
            title="Cancel"
            onClick={close}
            className={cn('flex size-(--target-min) items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-foreground/10 hover:text-foreground', FOCUS)}
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </div>
        {spaces.length > 1 && (
          <PickField icon={<Brain aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.8} />}>
            <select aria-label="Space" className={cn(PICK, 'appearance-none pr-6 pl-7')} value={space?.id ?? ''} onChange={(event) => setSpaceId(event.target.value)}>
              {spaces.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            </select>
          </PickField>
        )}
        <PickField icon={<Folder className="size-3.5 text-muted-foreground" strokeWidth={1.8} />}>
          <select aria-label="Project" className={cn(PICK, 'appearance-none pr-6 pl-7')} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((project) => <option key={project.projectId} value={project.projectId}>{project.displayName}</option>)}
          </select>
        </PickField>
        {agents.choice && (
          <PickField icon={<Bot aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.8} />}>
            <AgentPicker groups={agents.groups} choice={agents.choice} onChoose={agents.choose} className={cn(PICK, 'w-full appearance-none truncate pr-6 pl-7')} />
          </PickField>
        )}
        <textarea
          autoFocus
          rows={2}
          value={prompt}
          aria-label="What should it do?"
          placeholder="What should it do? (optional)"
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) return;
            event.preventDefault();
            void run(event.altKey);
          }}
          className={cn(PICK, 'resize-none py-1')}
        />
        <div className="flex gap-1.5">
          <button type="button" className={cn(ACTION, 'flex-1 bg-primary font-semibold text-primary-foreground hover:opacity-90')} disabled={!projectId || starting} onClick={() => void run(false)}>Open</button>
          <button type="button" className={cn(ACTION, 'hover:bg-foreground/10')} disabled={!projectId || starting || !prompt.trim()} onClick={() => void run(true)} title="Run in the background (Alt+Enter)">Background</button>
        </div>
      </div>
    </div>
  );
}
