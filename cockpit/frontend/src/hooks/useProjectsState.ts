import { useCallback, useEffect, useState } from 'react';

import { SPACE_HEADER } from '@/lib/space-header';
import * as paneStore from '@/stores/usePaneStore';
import { SPACE_CHANGED_EVENT, paneSpaceKey, useAllView, useSpaces } from '@/stores/useSpaceStore';
import { api, type ProjectsResponse } from '@/utils/api';
import type { Project } from '@/types/app';

const POLL_INTERVAL_MS = 5000;

type FetchOptions = { showLoadingState?: boolean };

export function findProjectOwningSession(projects: Project[], sessionId: string): Project | null {
  return projects.find((project) => project.sessions?.some((session) => session.id === sessionId)) ?? null;
}

/** Structural equality over JSON-shaped values; arrays compare positionally. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && sameValue(left[key], right[key]));
}

const isDocumentVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

const NO_PROJECTS: Project[] = [];
const spaceKey = (spaceId: string | null): string => spaceId ?? '';

/** Projects of each space seen in this tab, by space id ('' = main). */
/** Fired on window when a project changed hands outside the sidebar (a move into a shared space); the list reads again. */
export const PROJECTS_CHANGED_EVENT = 'cockpit-projects-changed';

export type ProjectsBySpace = Readonly<Record<string, Project[]>>;

/** Whether this tab has seen the space's project list yet. */
export const spaceLoaded = (bySpace: ProjectsBySpace, spaceId: string | null): boolean => spaceKey(spaceId) in bySpace;

/** One space's projects; a stable empty list for a space not loaded yet. */
export function projectsOfSpace(bySpace: ProjectsBySpace, spaceId: string | null): Project[] {
  return bySpace[spaceKey(spaceId)] ?? NO_PROJECTS;
}

export function useProjectsState() {
  // Kept per space: the desks of a space left open stay mounted, and their
  // panes resolve against their own space's projects, not the open one's — a
  // pane that lost its project would drop its terminal and its connection.
  const [projectsBySpace, setProjectsBySpace] = useState<ProjectsBySpace>({});
  const activeSpaceId = paneStore.useActiveSpaceId();
  const projects = projectsOfSpace(projectsBySpace, activeSpaceId);
  // Changes the open space's list only.
  const setProjects = useCallback((update: (previous: Project[]) => Project[]) => {
    const key = spaceKey(paneStore.getActiveSpaceId());
    setProjectsBySpace((bySpace) => {
      const previous = bySpace[key] ?? NO_PROJECTS;
      const next = update(previous);
      return next === previous ? bySpace : { ...bySpace, [key]: next };
    });
  }, []);
  const keepProjects = useCallback((key: string, fetched: Project[]) => {
    setProjectsBySpace((bySpace) => {
      const previous = bySpace[key];
      if (previous && previous.length > 0 && sameValue(previous, fetched)) return bySpace;
      return { ...bySpace, [key]: fetched };
    });
  }, []);
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  // No tab: Settings opens on its first tab (on a phone, on the list of sections).
  const [settingsInitialTab, setSettingsInitialTab] = useState<string | undefined>(undefined);

  const openSettings = useCallback((tab?: string) => {
    setSettingsInitialTab(tab);
    setShowSettings(true);
  }, []);

  const fetchProjects = useCallback(async (options: FetchOptions = {}) => {
    const showLoadingState = options.showLoadingState ?? true;
    if (showLoadingState) setIsLoadingProjects(true);
    try {
      // The request goes to the space open now; its answer belongs to that
      // space even if the user switched while it was underway.
      const key = spaceKey(paneStore.getActiveSpaceId());
      const response = await api.projects();
      if (!response.ok) throw new Error(`Request failed with status ${response.status}`);
      const body = (await response.json()) as ProjectsResponse;
      keepProjects(key, Array.isArray(body?.projects) ? body.projects : []);
    } catch (error) {
      console.error('Error fetching projects:', error);
    } finally {
      if (showLoadingState) setIsLoadingProjects(false);
    }
  }, [keepProjects]);

  const refreshProjectsSilently = useCallback(() => fetchProjects({ showLoadingState: false }), [fetchProjects]);

  const handleSidebarRefresh = useCallback(() => refreshProjectsSilently(), [refreshProjectsSilently]);

  useEffect(() => {
    void fetchProjects({ showLoadingState: true });
  }, [fetchProjects]);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (isDocumentVisible()) void refreshProjectsSilently();
    };
    const interval = window.setInterval(refreshIfVisible, POLL_INTERVAL_MS);
    const onSpaceChanged = () => {
      void refreshProjectsSilently();
    };
    window.addEventListener('focus', refreshIfVisible);
    window.addEventListener(SPACE_CHANGED_EVENT, onSpaceChanged);
    window.addEventListener(PROJECTS_CHANGED_EVENT, onSpaceChanged);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshIfVisible);
      window.removeEventListener(SPACE_CHANGED_EVENT, onSpaceChanged);
      window.removeEventListener(PROJECTS_CHANGED_EVENT, onSpaceChanged);
    };
  }, [refreshProjectsSilently]);

  // The sidebar's All view lists the other spaces' projects too. One that does
  // not answer keeps what was last seen of it.
  const allView = useAllView();
  const spaces = useSpaces();
  // The id of the space `projects` belong to (the same key picked them); null while the space list has not loaded.
  const projectsSpaceId = spaces.find((space) => paneSpaceKey(space) === activeSpaceId)?.id ?? null;
  useEffect(() => {
    if (!allView) return;
    const fetchOtherSpaces = () => {
      for (const space of spaces) {
        const spaceId = paneSpaceKey(space);
        if (spaceId === paneStore.getActiveSpaceId()) continue;
        void fetch('/api/projects', { headers: { [SPACE_HEADER]: space.id } })
          .then((response) => (response.ok ? (response.json() as Promise<ProjectsResponse>) : null))
          .then((body) => { if (Array.isArray(body?.projects)) keepProjects(spaceKey(spaceId), body.projects); })
          .catch(() => { /* host unreachable: the next round asks again */ });
      }
    };
    const refreshIfVisible = () => { if (isDocumentVisible()) fetchOtherSpaces(); };
    fetchOtherSpaces();
    const interval = window.setInterval(refreshIfVisible, POLL_INTERVAL_MS);
    window.addEventListener('focus', refreshIfVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshIfVisible);
    };
  }, [allView, spaces, keepProjects]);

  // An empty pane stays empty with a single project too: its launcher (components/session-launcher)
  // already picks that project, and a session starts only once the user asks for one.

  const handleSessionDelete = useCallback((sessionId: string) => {
    for (const pane of paneStore.getPanes()) {
      if (pane.sessionId !== sessionId) continue;
      if (paneStore.isPaneProtected(pane.id)) paneStore.clearPane(pane.id);
      else paneStore.removePane(pane.id);
    }
    setProjects((previous) =>
      previous.map((project) => {
        if (!project.sessions?.some((session) => session.id === sessionId)) return project;
        const previousTotal = Number(project.sessionMeta?.total ?? 0) || 0;
        return {
          ...project,
          sessions: project.sessions.filter((session) => session.id !== sessionId),
          sessionMeta: { ...project.sessionMeta, total: Math.max(0, previousTotal - 1), hasMore: false },
        };
      }),
    );
  }, [setProjects]);

  const handleProjectDelete = useCallback((projectId: string) => {
    for (const pane of paneStore.getPanes()) {
      if (pane.projectId === projectId) {
        paneStore.updatePane(pane.id, { projectId: null, sessionId: paneStore.newCliSessionId() });
      }
    }
    setProjects((previous) => previous.filter((project) => project.projectId !== projectId));
  }, [setProjects]);

  return {
    projects,
    projectsSpaceId,
    projectsBySpace,
    isLoadingProjects,
    showSettings,
    settingsInitialTab,
    setShowSettings,
    openSettings,
    fetchProjects,
    refreshProjectsSilently,
    handleSessionDelete,
    handleProjectDelete,
    handleSidebarRefresh,
  };
}
