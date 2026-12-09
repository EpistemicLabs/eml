// The nav's markers, only where something needs the user: Spaces counts the joins waiting for their confirmation
// (an invite with a pending join, in a shared space they own); EML Plugins says a sign-in needs renewing; Agents warns
// when an agent can't start sessions (the CLI it starts with has nothing to run on); Subscriptions & APIs warns while a
// space can't start until its agent signs in to the browser sign-in it runs on (lib/sign-in-needs.ts).
import { useConnections } from '@/lib/plugins-admin';
import { useSignInNeeds } from '@/lib/sign-in-needs';
import type { Team } from '@/lib/team';
import { useTeams } from '@/stores/useTeamStore';

import type { SettingsMainTab } from '../types/types';
import { cantStart, useAgents } from './useAgents';

export type SettingsMarker = { tone: 'you' | 'stopped' | 'warn'; text: string; label: string };

/** The joins waiting for this user's confirmation in one space's team. */
export function pendingJoins(team: Team | undefined): number {
  if (!team?.shared || team.member?.role !== 'owner') return 0;
  return team.invites.filter((invite) => invite.pending).length;
}

export const joinsLabel = (count: number) => `${count} ${count === 1 ? 'join waits' : 'joins wait'} for you`;

export function useSettingsMarkers(): Partial<Record<SettingsMainTab, SettingsMarker>> {
  const teams = useTeams();
  const { data: connections } = useConnections();
  const { agents } = useAgents();
  const needs = useSignInNeeds();
  const joins = Object.values(teams).reduce((sum, team) => sum + pendingJoins(team), 0);
  const markers: Partial<Record<SettingsMainTab, SettingsMarker>> = {};
  if (agents.some(cantStart)) markers.agents = { tone: 'warn', text: '!', label: "An agent can't start sessions" };
  if (needs.length > 0) markers.subscriptions = { tone: 'warn', text: '!', label: "A space can't start until you sign in" };
  if (joins > 0) markers.spaces = { tone: 'you', text: String(joins), label: joinsLabel(joins) };
  if (connections?.some((connection) => connection.signInNeeded)) {
    markers.plugins = { tone: 'stopped', text: '!', label: 'A plugin sign-in needs renewing' };
  }
  return markers;
}
