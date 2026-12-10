import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { Menu, type MenuItem } from './Menu';
import { FOCUS } from './styles';

/** A chip in a row of choices: a label in the quiet ink, the value, and ▾ when it opens a menu. */
export const CHIP = cn('inline-flex size-auto min-h-(--target-min) max-w-full items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-ui text-foreground hover:bg-(--color-v2-hover)', FOCUS);

function ChipBody({ label, value, menu = true, icon }: { label: string; value: ReactNode; menu?: boolean; icon?: ReactNode }) {
  return (
    <>
      {icon}
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate">{value}</span>
      {menu && <span aria-hidden className="text-muted-foreground">▾</span>}
    </>
  );
}

/** A choice that opens a menu of its options. */
export function PickChip({ label, value, items, icon }: { label: string; value: string; items: MenuItem[]; icon?: ReactNode }) {
  return <Menu label={`${label}: ${value}`} items={items} align="start" className={CHIP}><ChipBody label={label} value={value} icon={icon} /></Menu>;
}

/** A choice that is fixed: the same chip without the menu. */
export function StaticChip({ label, value, icon }: { label: string; value: ReactNode; icon?: ReactNode }) {
  return <span className={cn(CHIP, 'hover:bg-card')}><ChipBody label={label} value={value} menu={false} icon={icon} /></span>;
}
