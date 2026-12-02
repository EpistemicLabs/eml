// The board: the six state columns side by side (Done only while "Show done" is on), each with its glyph, name
// and count, cards newest first (mockups TasksBoardV2, TasksBoardTeamV2).
import type { Board, BoardTask } from '@/lib/task-board';
import { cn } from '@/lib/utils';

import { ColumnGlyph } from './parts';
import { TaskCard } from './TaskCard';
import type { V2Column } from './tasksModel';

export function TasksBoard({ board, columns, agents, now, movedId, onOpen }: {
  board: Board;
  columns: Array<{ key: V2Column; name: string; rule: string; tasks: BoardTask[] }>;
  agents: ReadonlySet<string>;
  now: number;
  movedId: string | null;
  onOpen: (task: BoardTask) => void;
}) {
  return (
    <div className={cn('grid min-h-full flex-1', columns.length === 6 ? 'grid-cols-6' : 'grid-cols-5')}>
      {columns.map((col) => (
        <section key={col.key} aria-label={col.name} className="flex min-w-0 flex-col gap-2 border-r border-border bg-(--color-v2-column) px-2.5 py-3 last:border-r-0">
          <h2 className="m-0 flex h-7 items-center gap-2 px-1 text-body font-semibold">
            <ColumnGlyph column={col.key} />
            {col.name}
            <span className="text-ui font-medium tabular-nums text-(--color-v2-faint)">{col.tasks.length}</span>
          </h2>
          {col.tasks.length > 0 && <p className="m-0 mx-1 text-ui text-muted-foreground">{col.rule}</p>}
          {col.tasks.map((t) => (
            <TaskCard key={`${t.spaceId}:${t.id}`} task={t} board={board} agents={agents} now={now} moved={movedId === t.id} onOpen={onOpen} />
          ))}
        </section>
      ))}
    </div>
  );
}
