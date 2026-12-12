// The plan limits over the panes (host GET /api/subscriptions/usage, lib/plan-usage.ts): one strip per subscription a
// space runs on whose week or month is at 80 % or more, saying how much is used and when it resets, and at the limit
// that the sessions of its spaces can't run until then; for a per-model limit (Opus), only that the model can't be used. A warning, never broken: the info tone at 100 % too. Its link
// opens Settings › Subscriptions & APIs, where every window shows. Dismissed, it stays away until its level or its
// reset changes.
import { Gauge } from 'lucide-react';

import { usePaletteOps } from '@/contexts/PaletteOpsContext';
import { limitWords, modelOf, usageBanners, usePlanUsage, type UsageBanner as Shown } from '@/lib/plan-usage';
import { namesInWords } from '@/lib/runtime-migration';
import { useSubscriptions } from '@/lib/subscriptions';
import { formatWhen, useTimeZone } from '@/lib/time-zone';
import { useSpaces } from '@/stores/useSpaceStore';
import { Banner, BannerLink } from './Banner';

function bannerText(banner: Shown, now: number, zone: string): string {
  const limit = limitWords(banner.window.label);
  const spaces = namesInWords(banner.spaces);
  const resets = banner.window.resetsAt === null ? null : formatWhen(banner.window.resetsAt, now, zone);
  const model = modelOf(banner.window.label);
  if (banner.level === 'reached' && model) {
    return `${banner.name} has reached its ${limit}${resets ? ` until ${resets}` : ''}. ${model} can't be used in ${spaces} until ${resets ? 'then' : 'it resets'}.`;
  }
  if (banner.level === 'reached') {
    return resets
      ? `${banner.name} has reached its ${limit} until ${resets}. Sessions in ${spaces} can't run until then.`
      : `${banner.name} has reached its ${limit}. Sessions in ${spaces} can't run until it resets.`;
  }
  return `${banner.name} has used ${banner.window.usedPercent} % of its ${limit}.${resets ? ` It resets ${resets}.` : ''} Runs: ${spaces}.`;
}

export default function UsageBanner() {
  const { data: usage } = usePlanUsage();
  const { data: subs } = useSubscriptions();
  const spaces = useSpaces();
  const { zone } = useTimeZone();
  const { openSettings } = usePaletteOps();
  if (!usage || !subs) return null;
  const now = Date.now();
  return (
    <>
      {usageBanners(usage, subs, spaces).map((banner) => (
        <Banner
          key={banner.subscriptionId}
          tone="info"
          icon={Gauge}
          dismissKey={banner.dismissKey}
          actions={<BannerLink onClick={() => openSettings('subscriptions')}>Open Subscriptions &amp; APIs</BannerLink>}
        >
          {bannerText(banner, now, zone)}
        </Banner>
      ))}
    </>
  );
}
