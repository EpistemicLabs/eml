// The four pages in the sidebar, in the agreed order Missions · Tasks · Brain · Inbox (decision
// navigation-with-missions), with their markers: Brain counts what is due for review in all spaces,
// Inbox what waits for you (a grey dot for unread answers when nothing waits). Missions and Tasks
// carry none (decision sidebar-one-marker-per-row).
import { Brain, Flag, Inbox, SquareCheck } from 'lucide-react';

import { useUnreadAnswers } from '@/hooks/useUnreadAnswers';
import { reset as resetBrainSurface } from '@/lib/brain-nav';
import { useTaskBoard } from '@/lib/task-board';
import { unreadLabel } from '@/components/task-board/parts';
import { useTaskView } from '@/stores/useTaskViewStore';
import { setTopView, useTopView } from '@/stores/useTopViewStore';

import { openInbox, openTasks } from '@/components/top-bar/taskPages';
import { useReviewCounts } from '@/lib/useReviewCounts';

import { type Marker, navMarker } from '../markers';

export interface NavRow {
  key: 'missions' | 'tasks' | 'brain' | 'inbox';
  label: string;
  icon: typeof Inbox;
  current: boolean;
  marker: Marker;
  markerLabel: string | null;
  /** The keyboard way there, for the tooltip. */
  hint?: string;
  onSelect: () => void;
}

export function useNavRows(): NavRow[] {
  const topView = useTopView();
  const { view } = useTaskView();
  const inbox = useTaskBoard().data?.counts?.inbox ?? 0;
  const unread = useUnreadAnswers().length;
  const reviews = useReviewCounts().total;

  const inboxMarker = navMarker(inbox, unread > 0);
  const brainMarker = navMarker(reviews);
  return [
    { key: 'missions', label: 'Missions', icon: Flag, current: topView === 'missions', marker: { kind: 'none' }, markerLabel: null, onSelect: () => setTopView('missions') },
    { key: 'tasks', label: 'Tasks', icon: SquareCheck, current: topView === 'tasks' && view !== 'inbox', marker: { kind: 'none' }, markerLabel: null, hint: 'G then N or P', onSelect: () => openTasks() },
    {
      key: 'brain', label: 'Brain', icon: Brain, current: topView === 'brain', marker: brainMarker,
      markerLabel: reviews > 0 ? `${reviews} to review` : null,
      onSelect: () => { if (topView === 'brain') resetBrainSurface('tab'); else setTopView('brain'); },
    },
    {
      key: 'inbox', label: 'Inbox', icon: Inbox, current: topView === 'tasks' && view === 'inbox', marker: inboxMarker,
      markerLabel: inbox > 0 ? `${inbox} waiting for you` : unread > 0 ? unreadLabel(unread) : null,
      hint: 'G then I', onSelect: () => openInbox(),
    },
  ];
}
