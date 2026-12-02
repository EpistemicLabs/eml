// The Inbox's left column (decision inbox-left-column-and-headers, mockup InboxV2): a one-row header with "Inbox" and
// the space filter shared with Tasks (all spaces by default), then only what waits for the viewer, one row per item
// and no section heading, Unread answers folded at the end, and Running pinned to the bottom.
import { LayoutGrid } from 'lucide-react';

import type { UnreadProps } from '@/components/task-board/InboxView';
import type { Board, InboxItem } from '@/lib/task-board';
import type { WorkingRow } from '@/lib/working-now';

import { FilterMenu } from '../tasks/FilterMenu';
import { InboxRow } from './InboxRow';
import { isCurrent, rowKey } from './inboxModel';
import { RunningBox } from './RunningBox';
import { UnreadSection } from './UnreadSection';

export function InboxSide({ spaces, spaceId, onSpace, rows, now, openId, openAsk, openSessionId, onOpen, unread, running }: {
  spaces: Board['spaces'];
  spaceId: string | null;
  onSpace: (spaceId: string | null) => void;
  /** The waiting items of the picked space, newest first. */
  rows: InboxItem[];
  now: number;
  openId: string | null;
  openAsk: string | null;
  openSessionId: string | null;
  onOpen: (item: InboxItem) => void;
  unread: UnreadProps;
  running: { rows: WorkingRow[]; open: boolean; current: string | null; onToggle: () => void; onOpen: (row: WorkingRow) => void };
}) {
  const space = spaces.find((s) => s.id === spaceId);
  return (
    <nav aria-label="Inbox list" className="flex min-h-0 w-(--size-v2-side) shrink-0 flex-col border-r border-border bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border pr-2 pl-3.5">
        <h1 className="m-0 text-heading font-semibold">Inbox</h1>
        <span className="flex-1" />
        <FilterMenu label="Space" icon={LayoutGrid} text={space?.name ?? 'All spaces'} set={!!space}
          options={[{ value: '', label: 'All spaces' }, ...spaces.map((s) => ({ value: s.id, label: s.name }))]}
          picked={new Set([space?.id ?? ''])} onPick={(v) => onSpace(v || null)} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows.length === 0 && (
          <div className="px-3.5 py-4 text-ui text-muted-foreground">
            <b className="block text-body font-semibold text-foreground">Nothing needs you</b>
            {unread.sessions.length > 0
              ? `${unread.sessions.length} session${unread.sessions.length === 1 ? '' : 's'} answered since you last looked.`
              : 'New questions and results land here.'}
          </div>
        )}
        {rows.map((item) => (
          <InboxRow key={rowKey(item)} item={item} now={now} current={isCurrent(item, openId, openAsk)} onOpen={onOpen} />
        ))}
        <UnreadSection unread={unread} now={now} openSessionId={openSessionId} />
      </div>
      <RunningBox rows={running.rows} now={now} open={running.open} current={running.current} onToggle={running.onToggle} onOpen={running.onOpen} />
    </nav>
  );
}
