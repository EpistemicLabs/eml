// The spaces on a browser sign-in that is not signed in on this computer: they can't start until it is. One sign-in
// per subscription (its one folder serves every agent and space on it), so all its spaces share it. Settings ›
// Subscriptions & APIs says so under the subscription's chips; the Settings nav marks the section while any is left
// (useSettingsMarkers). It asks the same queries as useBrowserSubscriptionSignIn, so both read one answer.
import { useQueries } from '@tanstack/react-query';

import { spaceRuns, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { browserSignInQuery, useSubscriptions, type Subscription } from './subscriptions';

export type SignInNeed = {
  subscription: Pick<Subscription, 'id' | 'name' | 'cli'>;
  /** The agent the sign-in runs for (that of its first space); never shown. */
  agent: string;
  /** Its spaces on the subscription, in the spaces' order. */
  spaces: SpaceInfo[];
};

/** Per browser sign-in, the spaces on it that can't start for the missing sign-in. */
export function useSignInNeeds(): SignInNeed[] {
  const { data: subs } = useSubscriptions();
  const spaces = useSpaces();
  const groups: Array<{ subscription: Subscription & { cli: 'claude' | 'codex' }; agent: string; spaces: SpaceInfo[] }> = [];
  for (const sub of subs ?? []) {
    if (sub.kind !== 'signin' || sub.cli === 'qwen') continue;
    for (const space of spaces) {
      if (space.use?.[sub.cli] !== sub.id || !space.agent || !spaceRuns(space)) continue;
      const group = groups.find((item) => item.subscription.id === sub.id);
      if (group) group.spaces.push(space);
      else groups.push({ subscription: sub as Subscription & { cli: 'claude' | 'codex' }, agent: space.agent, spaces: [space] });
    }
  }
  const answers = useQueries({ queries: groups.map((group) => browserSignInQuery(group.subscription.cli, group.agent, group.subscription.id)) });
  return groups.filter((_, index) => answers[index]?.data?.signedIn === false);
}
