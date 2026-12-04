import { useSyncExternalStore } from 'react';

/**
 * The compact layout: a phone-sized screen. One pane fills the screen, the
 * sidebar is a drawer, and terminals take input from an on-screen key row and
 * a composer instead of the hardware keyboard the desktop layout assumes.
 *
 * Decided by width alone, so a narrow desktop window gets the same layout a
 * phone does and the two can be tested side by side.
 */
export const COMPACT_LAYOUT_QUERY = '(max-width: 767px)';

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(COMPACT_LAYOUT_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function isCompact(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(COMPACT_LAYOUT_QUERY).matches;
}

/** A touch screen, not a narrow window: what the view of a session may follow, since resizing must not take a session over. */
export function isTouchScreen(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

export function useCompactLayout(): boolean {
  return useSyncExternalStore(subscribe, isCompact, () => false);
}

/**
 * Wide enough for the Inbox's list and an open task side by side (Tailwind's lg). Below it the Inbox opens nothing
 * by itself (decision redesign-slice-3-inplace-build-choices).
 */
export const SIDE_BY_SIDE_QUERY = '(min-width: 1024px)';

function subscribeSideBySide(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(SIDE_BY_SIDE_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** Without matchMedia (tests) a desktop is assumed, as useCompactLayout does. */
function isSideBySide(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia(SIDE_BY_SIDE_QUERY).matches;
}

export function useSideBySide(): boolean {
  return useSyncExternalStore(subscribeSideBySide, isSideBySide, () => true);
}
