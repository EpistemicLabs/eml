// The line a tree folds its done branches into ("4 done"); a click shows or hides them. One place for every task tree.
import { TreeItem } from '@/shared/view/ui';

import { sizeOf, type Branch } from './related';

export function DoneRow({ branches, open, onToggle }: { branches: Branch[]; open: boolean; onToggle: () => void }) {
  const words = `${branches.reduce((sum, b) => sum + sizeOf(b), 0)} done`;
  return (
    <TreeItem
      line="solid"
      label={`${words}, ${open ? 'hide' : 'show'}`}
      onSelect={onToggle}
      content={<span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">{open ? '▾' : '▸'} {words}</span>}
    />
  );
}
