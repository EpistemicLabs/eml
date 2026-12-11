// What the search window shows beside its list (CommandPalette): the picked task in the same panel as the Inbox's, the
// picked file's preview with the task it comes from, or, before a pick, an empty frame in the panel's own columns.
// On a narrow screen it is a screen of its own over the list, with "‹ Search" back.
import type { ComponentProps, RefObject } from 'react';

import type { AllSession } from '@/components/sidebar/allSessions';
import { MediaView } from '@/components/media/MediaView';
import type { RecentFile } from '@/components/media/files';
import { TaskPanel, type TaskSurface } from '@/components/task-board/TaskPanel';
import type { TaskPanelActions } from '@/components/task-board/useTaskPanelActions';
import { CloseTool } from '@/components/ui/pane-tools';
import { taskOfFile } from '@/lib/search-modal';
import { type Board, type BoardTask, taskName } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { BUTTON, LABEL, PhoneBack, PhoneHeader, PhoneScreen } from '@/shared/view/ui';
import { setSearchChat, useSearchModal } from '@/stores/useSearchModalStore';
import type { SpaceInfo } from '@/stores/useSpaceStore';

/** The surface id the window's chat goes by (scroll and draft are kept per surface). */
export const SEARCH_PANE_ID = 'search';

const COLUMNS = 'grid min-h-0 flex-1 grid-cols-1 bg-card lg:grid-cols-(--grid-task)';
const HEADER = 'flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2';

export function SearchDetail({ board, task, file, openedAt, now, sessions, sessionsLoaded, spaces, desk, actions, acting, chatRef, narrow, onOpenTask, onBack, onClose }: {
  board: Board | undefined;
  /** The picked task, as the board has it now. */
  task: BoardTask | null;
  /** The picked file. */
  file: RecentFile | null;
  openedAt: number;
  now: number;
  sessions: AllSession[];
  sessionsLoaded: boolean;
  spaces: SpaceInfo[];
  desk: ComponentProps<typeof TaskPanel>['desk'];
  actions: TaskPanelActions;
  acting: boolean;
  chatRef: RefObject<HTMLElement | null>;
  narrow: boolean;
  onOpenTask: (task: BoardTask) => void;
  /** Back to the list (a narrow screen). */
  onBack: () => void;
  /** Close the window. */
  onClose: () => void;
}) {
  const { chat } = useSearchModal();
  const surface: TaskSurface = {
    titleId: 'search-task-title', chatId: 'search-task-chat', paneId: SEARCH_PANE_ID, backLabel: 'Search',
    chatOpen: chat, setChatOpen: setSearchChat,
  };
  if (board && task) {
    return (
      <TaskPanel
        key={task.id}
        {...actions}
        task={task}
        board={board}
        now={now}
        sessions={sessions}
        sessionsLoaded={sessionsLoaded}
        spaces={spaces}
        openedAt={openedAt}
        acting={acting}
        desk={desk}
        surface={surface}
        chatRef={chatRef}
        onOpenTask={onOpenTask}
        phone={narrow}
        onClose={narrow ? onBack : onClose}
      />
    );
  }
  if (board && file) return <FilePreview key={file.path} board={board} file={file} narrow={narrow} onOpenTask={onOpenTask} onBack={onBack} onClose={onClose} />;
  return <Placeholder onClose={onClose} />;
}

/** The task panel's two columns with nothing in them yet; static, as nothing is loading. */
function Placeholder({ onClose }: { onClose: () => void }) {
  const bar = 'h-3 rounded-md bg-(--color-v2-band)';
  return (
    <div className={cn(COLUMNS, 'relative')}>
      <div aria-hidden className="flex min-w-0 flex-col border-r border-border">
        <div className={HEADER}><div className={cn(bar, 'w-1/3')} /></div>
        <div className="flex flex-col gap-3 p-4">
          <div className={cn(bar, 'w-11/12')} /><div className={cn(bar, 'w-3/5')} /><div className={cn(bar, 'w-2/5')} />
          <div className="h-24 rounded-md bg-(--color-v2-band)" />
        </div>
      </div>
      <div className="flex min-w-0 flex-col">
        <div className={HEADER}>
          <div aria-hidden className={cn(bar, 'w-1/4')} />
          <span className="flex-1" />
          <CloseTool label="Close" onClick={onClose} />
        </div>
        <div aria-hidden className="flex flex-col gap-3 p-4">
          <div className={cn(bar, 'w-3/4')} /><div className={cn(bar, 'w-5/6')} /><div className={cn(bar, 'w-1/2')} />
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-11 bottom-0 flex flex-col items-center justify-center gap-1 p-6 text-center text-body text-muted-foreground">
        <b className="font-semibold text-foreground">No task selected</b>
        <span>Pick one on the left to see the task and its chat here.</span>
      </div>
    </div>
  );
}

/** A file a chat named: the file itself, and the task it comes from. */
function FilePreview({ board, file, narrow, onOpenTask, onBack, onClose }: {
  board: Board;
  file: RecentFile;
  narrow: boolean;
  onOpenTask: (task: BoardTask) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const task = taskOfFile(file, board);
  const name = <span className="min-w-0 truncate text-body font-semibold">{file.name}</span>;
  const view = <div className="flex min-h-0 flex-1 flex-col p-4"><MediaView file={file} /></div>;
  const from = (
    <section aria-label="From" className="flex flex-col items-start gap-2 p-4">
      <span className={LABEL}>From</span>
      <b className="text-body font-semibold break-words">{task ? taskName(task) : file.sessionTitle}</b>
      {task
        ? <button type="button" className={cn(BUTTON, 'max-md:min-h-(--target-touch)')} onClick={() => onOpenTask(task)}>Show task</button>
        : <span className="text-ui text-muted-foreground">No task</span>}
    </section>
  );
  if (narrow) {
    return (
      <PhoneScreen label="File" header={<PhoneHeader leading={<PhoneBack label="Search" onClick={onBack} />}>{name}</PhoneHeader>}>
        {from}
        {view}
      </PhoneScreen>
    );
  }
  return (
    <div className={cn(COLUMNS, 'grid-rows-[minmax(0,1fr)]')}>
      <div className="flex min-h-0 min-w-0 flex-col border-r border-border">
        <div className={HEADER}>{name}</div>
        {view}
      </div>
      <div className="flex min-h-0 min-w-0 flex-col">
        <div className={HEADER}>
          <span className="flex-1" />
          <CloseTool label="Close" onClick={onClose} />
        </div>
        {from}
      </div>
    </div>
  );
}
