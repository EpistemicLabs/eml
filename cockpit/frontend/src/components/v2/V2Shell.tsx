// The new interface's shell (decision redesign-behind-a-switch). AppContent runs every hook and
// hands its state over; this lays it out like AppContent's own return, with the new sidebar and
// pages: the same banners, desks (every visited desk stays mounted, only the active one shows),
// engram drawer, dialogs, palette and toasts. Not here: the phone layout (a phone keeps the old UI)
// and the tasks card (decision tasks-card-out-of-ui; its code stays). Keep the overlay list in step
// with AppContent: V2Shell.test.tsx checks it.
import { useLayoutEffect } from 'react';

import BrainHygieneBanner from '@/components/app/BrainHygieneBanner';
import AgentUpgradeBanner from '@/components/app/AgentUpgradeBanner';
import LinkFoldersBanner from '@/components/app/LinkFoldersBanner';
import { PaneGridLayout } from '@/components/app/PaneGrid';
import TeamBanner from '@/components/app/TeamBanner';
import UpdateBanner from '@/components/app/UpdateBanner';
import CommandPalette from '@/components/command-palette/CommandPalette';
import { OpenTaskToast } from '@/components/command-palette/OpenTaskToast';
import { EngramDrawer } from '@/components/engram-drawer';
import { FirstRunSignIn } from '@/components/first-run/FirstRun';
import { FileSlideOver } from '@/components/media/FileSlideOver';
import { ProjectModals } from '@/components/projects/ProjectModals';
import type { ProjectActions } from '@/components/projects/useProjectActions';
import Settings from '@/components/settings/view/Settings';
import { ShortcutSheet } from '@/components/top-bar/ShortcutSheet';
import { projectsOfSpace, type ProjectsBySpace } from '@/hooks/useProjectsState';
import { APP_HEIGHT_VAR } from '@/hooks/useVisibleViewportHeight';
import { cn } from '@/lib/utils';
import { NEW_INTERFACE_CLASS } from '@/stores/useNewInterfaceStore';
import * as paneStore from '@/stores/usePaneStore';
import type { DeskState } from '@/stores/usePaneStore';
import { setTopView, type TopView } from '@/stores/useTopViewStore';
import type { Project, ProjectSession } from '@/types/app';

import './fonts';
import { V2BrainPage, V2MissionsPage, V2TasksPage } from './pages/V2Pages';
import { V2Sidebar } from './sidebar/V2Sidebar';

export interface V2ShellProps {
  keyboardOpen: boolean;
  projects: Project[];
  projectsBySpace: ProjectsBySpace;
  topView: TopView;
  desks: DeskState[];
  activeDeskId: string;
  mountedDeskIds: Set<string>;
  projectActions: ProjectActions;
  showSettings: boolean;
  settingsInitialTab: string | undefined;
  setShowSettings: (show: boolean) => void;
  openSettings: (tab?: string) => void;
  activeProject: Project | null;
  onSidebarRefresh: () => void;
  onProjectDelete: (projectId: string) => void;
  onSessionStarted: () => void;
  onStartNewChat: (project: Project) => void;
  onSessionSelect: (session: ProjectSession) => void;
}

export function V2Shell(props: V2ShellProps) {
  const { topView, desks, activeDeskId, mountedDeskIds, projects, projectsBySpace, projectActions } = props;

  // The tokens of the new interface (index.css html.ui-v2); index.html sets the class before first paint.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add(NEW_INTERFACE_CLASS);
    return () => root.classList.remove(NEW_INTERFACE_CLASS);
  }, []);

  return (
    <div data-app-root data-ui="v2" className="fixed inset-x-0 top-0 flex flex-col bg-background" style={{ height: `var(${APP_HEIGHT_VAR}, 100dvh)` }}>
      <div className="relative flex min-h-0 flex-1">
        <div className="relative z-(--z-chrome) flex-shrink-0 self-stretch">
          <V2Sidebar onShowSettings={(tab) => props.openSettings(tab)} />
        </div>

        <div className={cn('relative flex min-w-0 flex-1 flex-col', !props.keyboardOpen && 'pb-[env(safe-area-inset-bottom)]')}>
          {/* Over the panes, in this order (as AppContent): update, agent upgrade, shared brain, brain hygiene, folders. */}
          <div className="peer">
            <UpdateBanner />
            <AgentUpgradeBanner />
            <TeamBanner />
            <BrainHygieneBanner />
            <LinkFoldersBanner projects={projects} onChanged={props.onSidebarRefresh} onRemoved={props.onProjectDelete} />
          </div>
          <div className="relative min-h-0 min-w-0 flex-1">
            {topView === 'brain' && (
              <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col"><V2BrainPage /></div>
            )}
            {topView === 'tasks' && (
              <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col"><V2TasksPage projects={projectsBySpace} projectActions={projectActions} /></div>
            )}
            {topView === 'missions' && (
              <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col"><V2MissionsPage /></div>
            )}
            {/* All visited desks stay mounted, stacked in the same box; only the active one is shown,
                hidden (not unmounted) so each desk's terminals keep running. */}
            {desks
              .filter((desk) => desk.id === activeDeskId || mountedDeskIds.has(desk.id))
              .map((desk) => {
                const isDeskActive = topView === 'desks' && desk.id === activeDeskId;
                return (
                  <div key={desk.id} aria-hidden={!isDeskActive} inert={!isDeskActive} className="absolute inset-0 flex min-h-0 min-w-0 flex-col"
                    style={{ visibility: isDeskActive ? 'visible' : 'hidden' }}>
                    <PaneGridLayout
                      paneIds={desk.panes.map((p) => p.id)}
                      activePaneId={desk.activePaneId}
                      deskId={desk.id}
                      mainPaneId={desk.mainPaneId}
                      mainWidth={desk.mainWidth}
                      deskActive={isDeskActive}
                      compact={false}
                      projects={projectsOfSpace(projectsBySpace, desk.spaceId)}
                      onSessionStarted={props.onSessionStarted}
                      onStartNewChat={props.onStartNewChat}
                    />
                  </div>
                );
              })}
          </div>
        </div>
        <EngramDrawer projects={projects} />
      </div>

      <ProjectModals actions={projectActions} />
      <Settings isOpen={props.showSettings} onClose={() => props.setShowSettings(false)} initialTab={props.settingsInitialTab} />
      <FirstRunSignIn />
      <ShortcutSheet />
      <OpenTaskToast />
      <FileSlideOver />
      <CommandPalette
        projects={projects}
        selectedProject={props.activeProject}
        onStartNewChat={props.onStartNewChat}
        onOpenSettings={(tab) => props.openSettings(tab)}
        onShowView={(view) => {
          setTopView('desks');
          const active = paneStore.getActivePane();
          if (active) paneStore.setPaneView(active.id, view);
        }}
        onOpenSession={(sessionId, projectId) => {
          props.onSessionSelect({ id: sessionId, __projectId: projectId ?? undefined });
        }}
      />
    </div>
  );
}
