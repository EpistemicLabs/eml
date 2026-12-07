// The Brain page's filters (decision brain-page-purpose, board BrainTimelineA): mission, status, subject,
// tag, the types shown and the view (Day · Type · Graph). Remembered per viewer like the Tasks filters;
// the search text is not remembered. Same module-store pattern as useTaskViewStore.
import { useSyncExternalStore } from 'react';

import type { EngramType } from '@/lib/types';

export type BrainView = 'day' | 'type' | 'graph';

/** The types the page offers, in the chips' order. Tasks live on Tasks and Missions, not here. */
export const BRAIN_TYPES: readonly EngramType[] = ['decision', 'rule', 'note', 'reference', 'event', 'learning', 'status', 'profile', 'log'];
/** Off until switched on: session logs would drown the timeline. */
const HIDDEN_BY_DEFAULT: readonly EngramType[] = ['log'];

/** A mission id, NO_MISSION (the space's global scope), or null for every mission. */
export const NO_MISSION = '__none__';

export type BrainFilter = {
  mission: string | null;
  status: 'active' | 'all';
  subject: string | null;
  tag: string | null;
  hidden: EngramType[];
  view: BrainView;
  q: string;
};

const STORAGE_KEY = 'cockpit-brain-filter';
const DEFAULTS: BrainFilter = { mission: null, status: 'active', subject: null, tag: null, hidden: [...HIDDEN_BY_DEFAULT], view: 'day', q: '' };

const isView = (v: unknown): v is BrainView => v === 'day' || v === 'type' || v === 'graph';
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function load(): BrainFilter {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<BrainFilter> | null;
    if (!raw || typeof raw !== 'object') return DEFAULTS;
    return {
      mission: str(raw.mission),
      status: raw.status === 'all' ? 'all' : 'active',
      subject: str(raw.subject),
      tag: str(raw.tag),
      hidden: Array.isArray(raw.hidden) ? raw.hidden.filter((t): t is EngramType => BRAIN_TYPES.includes(t as EngramType)) : [...HIDDEN_BY_DEFAULT],
      view: isView(raw.view) ? raw.view : 'day',
      q: '',
    };
  } catch {
    return DEFAULTS;
  }
}

let state: BrainFilter = load();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function setBrainFilter(patch: Partial<BrainFilter>): void {
  state = { ...state, ...patch };
  try {
    const { q: _q, ...kept } = state;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(kept));
  } catch { /* per-viewer only */ }
  for (const listener of listeners) listener();
}

/** Back to the start: every filter at its default, the Day view (the space tab or the sidebar row again). */
export function resetBrainFilter(): void {
  setBrainFilter({ ...DEFAULTS, hidden: [...HIDDEN_BY_DEFAULT] });
}

export function getBrainFilter(): BrainFilter {
  return state;
}

export function useBrainFilter(): BrainFilter {
  return useSyncExternalStore(subscribe, getBrainFilter, getBrainFilter);
}
