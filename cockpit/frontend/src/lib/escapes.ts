import type { KeyboardEvent } from 'react';

/** Esc in an inline form leaves that form, and nothing around it (a sheet closes on an Esc nobody handled). */
export const escapes = (leave: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  leave();
};
