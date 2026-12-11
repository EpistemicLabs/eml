// The sections: on a wide screen a nav on the sidebar's ground beside the open one, with "Settings" on top;
// on a phone the whole first screen, a list with a chevron per row and × to close. Rows look like the app
// sidebar's (V2_ROW), grouped with a gap between groups; a row carries a marker only when its section needs the user.
import { ChevronRight, X } from 'lucide-react';

import { V2_LABEL, V2_LEAD, V2_ROW } from '@/components/sidebar/nav/styles';
import { cn } from '@/lib/utils';
import { DialogTitle, FOCUS } from '@/shared/view/ui';
import { SETTINGS_MAIN_TABS, type SettingsMainTabMeta } from '../constants/constants';
import { useSettingsMarkers, type SettingsMarker } from '../hooks/useSettingsMarkers';
import type { SettingsMainTab } from '../types/types';
import SettingsSign from './SettingsSign';

type SettingsSidebarProps = {
  activeTab: SettingsMainTab;
  onChange: (tab: SettingsMainTab) => void;
  onClose: () => void;
  className?: string;
};

const GROUPS = [1, 2, 3, 4, 5] as const;

export default function SettingsSidebar({ activeTab, onChange, onClose, className }: SettingsSidebarProps) {
  const markers = useSettingsMarkers();
  return (
    <aside
      className={cn(
        'relative flex w-(--size-v2-sidebar) flex-shrink-0 flex-col overflow-y-auto border-r border-border bg-(--color-v2-sidebar)',
        'max-md:w-full max-md:border-r-0 max-md:bg-card',
        className,
      )}
    >
      <div className="flex flex-shrink-0 items-center px-4 pt-4 pb-2 max-md:h-(--target-touch) max-md:py-0">
        <DialogTitle id="settings-title" className="not-sr-only text-title font-semibold text-foreground">Settings</DialogTitle>
      </div>
      <nav aria-label="Settings sections" className="flex flex-1 flex-col gap-3 px-2 pb-3 max-md:gap-4 max-md:px-0">
        {GROUPS.map((group) => (
          // Help sits at the nav's foot, apart from the settings themselves.
          <div key={group} className={cn('flex flex-col gap-px max-md:gap-0 max-md:divide-y max-md:divide-border', group === 5 && 'md:mt-auto')}>
            {SETTINGS_MAIN_TABS.filter((tab) => tab.group === group).map((tab) => (
              <SidebarItemRow key={tab.id} tab={tab} marker={markers[tab.id]} isActive={activeTab === tab.id} onClick={() => onChange(tab.id)} />
            ))}
          </div>
        ))}
      </nav>
      {/* On a phone the list is the sheet's first screen: × closes it (after the rows, so a desktop's first focus is a row). */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close settings"
        className={cn('absolute top-0 right-1 grid size-(--target-touch) place-items-center rounded-md text-muted-foreground hover:text-foreground md:hidden', FOCUS)}
      >
        <X aria-hidden className="size-5" />
      </button>
    </aside>
  );
}

function SidebarItemRow({ tab, marker, isActive, onClick }: { tab: SettingsMainTabMeta; marker?: SettingsMarker; isActive: boolean; onClick: () => void }) {
  const Icon = tab.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        V2_ROW,
        'max-md:h-(--target-touch) max-md:rounded-none max-md:px-4 max-md:text-foreground',
        'max-md:aria-[current=page]:bg-transparent max-md:aria-[current=page]:font-normal max-md:aria-[current=page]:shadow-none',
      )}
    >
      <span className={V2_LEAD}><Icon aria-hidden className="size-4" /></span>
      <span className={V2_LABEL}>{tab.label}</span>
      {marker && <SettingsSign tone={marker.tone} label={marker.label}>{marker.text}</SettingsSign>}
      <ChevronRight aria-hidden className="size-4 flex-shrink-0 text-(--color-v2-faint) md:hidden" />
    </button>
  );
}
