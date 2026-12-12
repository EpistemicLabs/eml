// The spaces on a browser sign-in that is not signed in on this computer: they can't start until it is. One sign-in
// per subscription (its one folder serves every agent and space on it), so all its spaces share it. Settings ›
// Subscriptions & APIs says so under the subscription's chips; the Settings nav marks the section while any is left
// (useSettingsMarkers). A sign-in the CLI could not say about, or whose check failed, is not known: it asks for no
// sign-in and marks nothing, and only Subscriptions & APIs says so, with a way to check again. It asks the same queries
// as useBrowserSubscriptionSignIn, so both read one answer.
import { useQueries } from '@tanstack/react-query';

import { spaceRuns, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { browserSignInQuery, signInCheckOf, useSubscriptions, type Subscription } from './subscriptions';

export type SignInNeed = {
  subscription: Pick<Subscription, 'id' | 'name' | 'cli'>;
  /** Its spaces on the subscription, in the spaces' order. */
  spaces: SpaceInfo[];
};

/** A browser sign-in whose state is not known: its check again, and whether that is under way. */
export type SignInUnknown = {
  subscription: Pick<Subscription, 'id' | 'name' | 'cli'>;
  retry: () => void;
  checking: boolean;
};

/** Per browser sign-in with spaces on it: those that can't start for the missing sign-in, and those not known. */
export function useSignInChecks(): { needs: SignInNeed[]; unknown: SignInUnknown[] } {
  const { data: subs } = useSubscriptions();
  const spaces = useSpaces();
  const groups: Array<{ subscription: Subscription & { cli: 'claude' | 'codex' }; spaces: SpaceInfo[] }> = [];
  for (const sub of subs ?? []) {
    if (sub.kind !== 'signin' || sub.cli === 'qwen') continue;
    const on = spaces.filter((space) => space.use?.[sub.cli] === sub.id && space.agent && spaceRuns(space));
    if (on.length > 0) groups.push({ subscription: sub as Subscription & { cli: 'claude' | 'codex' }, spaces: on });
  }
  const answers = useQueries({ queries: groups.map((group) => browserSignInQuery(group.subscription.cli, group.subscription.id)) });
  const needs: SignInNeed[] = [];
  const unknown: SignInUnknown[] = [];
  groups.forEach((group, index) => {
    const answer = answers[index];
    if (!answer) return;
    const check = signInCheckOf(answer);
    if (check === 'signed-out') needs.push(group);
    if (check === 'unknown') unknown.push({ subscription: group.subscription, retry: () => void answer.refetch(), checking: answer.isFetching });
  });
  return { needs, unknown };
}

/** Per browser sign-in, the spaces on it that can't start for the missing sign-in. */
export function useSignInNeeds(): SignInNeed[] {
  return useSignInChecks().needs;
}
