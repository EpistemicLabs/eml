// A solid window (90vh, max-w-settings): on the left the sections on the sidebar's ground under "Settings", on the
// right the open one with its title and one-line blurb, the close × at the top right; the right side scrolls, the
// nav stays. A page inside a section (a space, a plugin) puts "‹ Spaces" above its own title. On a phone a
// full-screen sheet: the list of sections first, a section with "‹ Settings" and its name in a top row whose divider
// shows once content scrolls under it (a navigation stack). The kit's Dialog closes it on Escape or a click beside it
// and keeps the focus inside while it is open.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Dialog, DialogContent, FOCUS } from '@/shared/view/ui';
import SettingsSidebar from './SettingsSidebar';
import { SettingsNavProvider, type SettingsBack, type SettingsNav, type SettingsPlace } from './SettingsNav';
import { SettingsSubPageProvider, type SettingsSubPage } from './SettingsSubPage';
import PreferencesTab from './tabs/PreferencesTab';
import AboutTab from './tabs/AboutTab';
import HelpTab from './tabs/HelpTab';
import AccountTab from './tabs/AccountTab';
import AgentTab from './tabs/AgentTab';
import SubscriptionsTab from './tabs/SubscriptionsTab';
import DataTab from './tabs/DataTab';
import AdvancedTab from './tabs/AdvancedTab';
import PluginsTab from './tabs/PluginsTab';
import SkillsTab from './tabs/SkillsTab';
import SpacesTab from './tabs/SpacesTab';
import { useSettingsController } from '../hooks/useSettingsController';
import { SETTINGS_MAIN_TABS } from '../constants/constants';
import type { SettingsMainTab, SettingsProps } from '../types/types';

/**
 * On a phone every field takes 16px text (smaller makes iOS zoom the page) and every button and field a full touch
 * target, whichever tab draws it.
 */
const PHONE_TARGETS = cn(
  'max-md:[&_input:not([type=checkbox]):not([type=radio])]:min-h-(--target-touch) max-md:[&_input:not([type=checkbox]):not([type=radio])]:text-(length:--text-field-touch)',
  'max-md:[&_select]:min-h-(--target-touch) max-md:[&_select]:text-(length:--text-field-touch) max-md:[&_textarea]:text-(length:--text-field-touch)',
  'max-md:[&_button:not([role=switch])]:min-h-(--target-touch)',
);

const BACK = cn('inline-flex min-h-(--target-min) items-center gap-0.5 rounded-md text-body font-medium text-muted-foreground hover:text-foreground', FOCUS);

function Settings({ isOpen, onClose, initialTab }: SettingsProps) {
  const {
    activeTab,
    setActiveTab,
    saveStatus,
    noteSaved,
    projectSortOrder,
    setProjectSortOrder,
    greetOnStart,
    setGreetOnStart,
  } = useSettingsController({ isOpen, initialTab: initialTab ?? 'account' });
  // On a phone: the list of sections, or one section. Opened for a named tab, it shows that tab.
  const [showSection, setShowSection] = useState(initialTab !== undefined);
  // The page inside the section a link opened it at; opening a section from the sidebar starts it at its start, and so
  // does opening the window (or opening it at another section), and closing it forgets it.
  const [navPlace, setNavPlace] = useState<SettingsPlace | null>(null);
  // The way back a link asked for: the section it was in, at the place that section last told the window (`here`).
  const [navBack, setNavBack] = useState<{ tab: SettingsMainTab; place: SettingsPlace } | null>(null);
  const here = useRef<SettingsPlace>({});
  const reportHere = useCallback((place: SettingsPlace) => { here.current = place; }, []);
  useEffect(() => {
    setNavPlace(null);
    setNavBack(null);
    if (isOpen) setShowSection(initialTab !== undefined);
  }, [isOpen, initialTab]);
  const openSection: SettingsNav = (tab, place, options) => {
    setNavBack(options?.back ? { tab: activeTab, place: here.current } : null);
    here.current = {};
    setActiveTab(tab);
    setNavPlace(place ?? null);
    setShowSection(true);
  };
  const back: SettingsBack | null = navBack && {
    label: SETTINGS_MAIN_TABS.find((tab) => tab.id === navBack.tab)?.label ?? navBack.tab,
    go: () => openSection(navBack.tab, navBack.place),
  };
  // A page open inside the section (a space, a plugin), as its tab reports it.
  const [subPage, setSubPage] = useState<SettingsSubPage | null>(null);
  const reportSubPage = useCallback((page: SettingsSubPage | null) => setSubPage(page), []);
  // The phone's top row shows its divider only once content scrolls under it; a new section or page starts at the top.
  const pane = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const pageKey = `${activeTab}/${subPage?.key ?? ''}`;
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
    setScrolled(false);
  }, [pageKey]);

  if (!isOpen) {
    return null;
  }

  const activeMeta = SETTINGS_MAIN_TABS.find((tab) => tab.id === activeTab) ?? SETTINGS_MAIN_TABS[0];
  const title = subPage?.title ?? activeMeta.label;
  const blurb = subPage ? subPage.blurb : activeMeta.blurb;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        aria-labelledby="settings-title"
        data-phone-view={showSection ? 'section' : 'list'}
        className={cn(
          // Solid, not glass (over the kit's glass-thick): a window to work in, not a control floating over the page.
          'flex h-(--size-settings) max-w-settings overflow-hidden rounded-2xl border-border! bg-card! shadow-modal! backdrop-filter-none!',
          // Phone: a full-screen sheet clear of the notch and the home indicator.
          'max-md:top-0 max-md:left-0 max-md:h-full max-md:max-w-none max-md:transform-none max-md:animate-fade-in max-md:rounded-none max-md:border-0',
          'max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)]',
        )}
      >
        <SettingsSidebar activeTab={activeTab} onChange={(tab) => openSection(tab)} onClose={onClose} className={cn(showSection && 'max-md:hidden')} />

        <section aria-label={title} className={cn('relative flex min-w-0 flex-1 flex-col', !showSection && 'max-md:hidden')}>
          {/* Phone: back to the list (or out of the page), the section's or the page's name centred. */}
          {showSection && (
            <div className={cn('grid h-(--target-touch) flex-shrink-0 grid-cols-3 items-center border-b px-2 md:hidden', scrolled ? 'border-border' : 'border-transparent')}>
              <button
                type="button"
                // The screen just opened takes the focus, so a reader starts here (hidden on a desktop, where it does nothing).
                autoFocus
                onClick={() => (subPage ? subPage.onBack() : setShowSection(false))}
                aria-label={subPage ? `Back to ${subPage.back}` : 'Back to all settings'}
                className={cn(BACK, 'min-h-(--target-touch) min-w-0 justify-self-start pr-2')}
              >
                <ChevronLeft aria-hidden className="size-5 flex-shrink-0" />
                <span className="truncate">{subPage ? subPage.back : 'Settings'}</span>
              </button>
              <span className="truncate text-center text-body font-semibold text-foreground">{title}</span>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className={cn('absolute top-3 right-3 z-(--z-sticky) grid size-(--target-comfortable) place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground max-md:hidden', FOCUS)}
          >
            <X aria-hidden className="size-4" />
          </button>

          <div ref={pane} onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)} className="min-h-0 flex-1 overflow-y-auto">
            <header className="max-w-measure px-7 pt-4 pb-1 max-md:px-4 max-md:pt-3 md:pr-14">
              {subPage && (
                <button type="button" onClick={subPage.onBack} className={cn(BACK, '-ml-1 mb-0.5 max-md:hidden')}>
                  <ChevronLeft aria-hidden className="size-4" />
                  {subPage.back}
                </button>
              )}
              {/* On a phone the top row names the section; a page's own title still heads it. */}
              <h2 className={cn('flex min-w-0 items-center gap-2 text-title font-semibold text-foreground', !subPage && 'max-md:sr-only')}>
                {subPage?.lead}
                <span className="min-w-0 break-words">{title}</span>
              </h2>
              {blurb && <p className="mt-0.5 text-body text-muted-foreground">{blurb}</p>}
            </header>

            <SettingsNavProvider value={{ open: openSection, place: navPlace, back, here: reportHere }}>
              <SettingsSubPageProvider value={reportSubPage}>
                {/* A section starts anew where it is opened at another page inside it. */}
                <div key={`${activeTab}\n${JSON.stringify(navPlace)}`} className={cn('flex max-w-measure animate-fade-in flex-col gap-7 px-7 pt-3 pb-8 has-[[data-wide]]:max-w-none max-md:px-4 max-md:pb-6', PHONE_TARGETS)}>
                  {activeTab === 'account' && <AccountTab />}

                  {activeTab === 'agents' && <AgentTab />}

                  {activeTab === 'subscriptions' && <SubscriptionsTab />}

                  {activeTab === 'spaces' && <SpacesTab />}

                  {activeTab === 'preferences' && (
                    <PreferencesTab
                      projectSortOrder={projectSortOrder}
                      onProjectSortOrderChange={setProjectSortOrder}
                      greetOnStart={greetOnStart}
                      onGreetOnStartChange={setGreetOnStart}
                      saveStatus={saveStatus}
                      onThemeSaved={() => noteSaved('theme')}
                      onCloseSettings={onClose}
                    />
                  )}

                  {activeTab === 'about' && <AboutTab />}

                  {activeTab === 'help' && <HelpTab />}

                  {activeTab === 'data' && <DataTab />}

                  {activeTab === 'advanced' && <AdvancedTab />}

                  {activeTab === 'plugins' && <PluginsTab />}

                  {activeTab === 'skills' && <SkillsTab />}
                </div>
              </SettingsSubPageProvider>
            </SettingsNavProvider>
          </div>
        </section>
      </DialogContent>
    </Dialog>
  );
}

export default Settings;
