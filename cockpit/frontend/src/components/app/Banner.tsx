// The strip over the panes that every banner renders through (update,
// brain hygiene, agent upgrade, shared space): one layout, and a tone that says
// the state, not the sender — info: a warning or something under way (orange), success:
// done (grey), destructive: broken (red). Tokens v2: colour only for meaning.
// Every banner has a ×: one dismissed with its `dismissKey`
// stays away in this browser until what it says changes (its key does).
import { useState, type ReactNode } from 'react';
import { Loader2, X, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { FIELD, FOCUS, HUE, PRIMARY } from '@/shared/view/ui';

export type BannerTone = 'info' | 'success' | 'destructive';

const TONE: Record<BannerTone, string> = {
  info: cn(HUE.warn.edge, HUE.warn.tint),
  success: 'border-border bg-card',
  destructive: cn(HUE.stopped.edge, HUE.stopped.tint),
};
const INK: Record<BannerTone, string> = { info: HUE.warn.ink, success: 'text-foreground', destructive: HUE.stopped.ink };

/** A field inside a banner's form (a handle, an invite link). */
export const BANNER_FIELD = cn(FIELD, 'min-h-(--target-min) w-auto px-2 text-ui');

const DISMISSED = 'eml.banners.dismissed';

function readDismissed(): string[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(DISMISSED) ?? '[]');
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether a banner with this key was dismissed here, and how to dismiss it; per browser, a convenience. */
function useDismissal(key: string | undefined): [boolean, () => void] {
  const [dismissed, setDismissed] = useState(() => (key ? readDismissed().includes(key) : false));
  const [seenKey, setSeenKey] = useState(key);
  // What the banner says changed: it shows again unless that was dismissed too.
  if (key !== seenKey) {
    setSeenKey(key);
    setDismissed(key ? readDismissed().includes(key) : false);
  }
  const dismiss = () => {
    setDismissed(true);
    if (!key) return;
    try {
      // The last few only: an old key never comes back.
      window.localStorage.setItem(DISMISSED, JSON.stringify([...readDismissed().filter((k) => k !== key), key].slice(-20)));
    } catch { /* no storage: dismissed until the next load */ }
  };
  return [dismissed, dismiss];
}

export function Banner({
  tone,
  icon: Icon,
  busy = false,
  detail,
  actions,
  onDismiss,
  dismissKey,
  below,
  children,
}: {
  tone: BannerTone;
  icon: LucideIcon;
  /** A spinner in place of the icon while an action runs. */
  busy?: boolean;
  /** A second, smaller line under the message (a reason, an error). */
  detail?: ReactNode;
  /** Buttons and links on the right, in the same row. */
  actions?: ReactNode;
  /** What dismissing does beyond hiding it (the host records it was seen). */
  onDismiss?: () => void;
  /** Names what the banner says; dismissed, it stays away here until this changes. */
  dismissKey?: string;
  /** Full-width content under the row (an opened report). */
  below?: ReactNode;
  children: ReactNode;
}) {
  const [dismissed, dismiss] = useDismissal(dismissKey);
  if (dismissed) return null;
  return (
    <div role={tone === 'destructive' ? 'alert' : 'status'} className={cn('mx-2 mt-2 flex-shrink-0 rounded-xl border px-3 py-2 text-body text-foreground', TONE[tone])}>
      <div className="flex items-center gap-2.5 max-md:flex-wrap max-md:gap-y-1.5">
        {busy
          ? <Loader2 aria-hidden className={cn('size-4 flex-shrink-0 animate-spin', INK[tone])} />
          : <Icon aria-hidden className={cn('size-4 flex-shrink-0', INK[tone])} />}
        <div className="min-w-0 flex-1">
          <div className="font-medium">{children}</div>
          {detail && <div className="mt-0.5 break-words font-code text-ui text-muted-foreground">{detail}</div>}
        </div>
        {/* On a phone the actions go to their own line under the message, which then has the full width. */}
        {(actions || onDismiss || dismissKey) && (
          <div className="flex flex-shrink-0 items-center gap-2.5 max-md:basis-full max-md:pl-6.5">
            {actions && <div className="flex flex-shrink-0 items-center gap-3">{actions}</div>}
            {(onDismiss || dismissKey) && (
              <button type="button" aria-label="Dismiss" title="Dismiss" className={cn('grid size-(--target-min) place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground max-md:ml-auto', FOCUS)} onClick={() => { dismiss(); onDismiss?.(); }}>
                <X aria-hidden className="size-4" />
              </button>
            )}
          </div>
        )}
      </div>
      {below}
    </div>
  );
}

/** The one main action of a banner: the filled primary button, at the small size. */
export function BannerButton({ disabled, onClick, ariaLabel, children }: { disabled?: boolean; onClick: () => void; /** A fuller name where several banners' buttons read the same. */ ariaLabel?: string; children: ReactNode }) {
  return (
    <button type="button" disabled={disabled} aria-label={ariaLabel} className={cn(PRIMARY, 'min-h-(--target-min) px-3 text-ui')} onClick={onClick}>
      {children}
    </button>
  );
}

/** A secondary action: a link-styled button, or a link when `href` is given. */
export function BannerLink({ href, icon: Icon, onClick, ariaLabel, disabled, children }: { href?: string; icon?: LucideIcon; onClick?: () => void; ariaLabel?: string; /** A button's only. */ disabled?: boolean; children: ReactNode }) {
  const className = cn('inline-flex min-h-(--target-min) items-center gap-1 rounded-md text-ui font-medium text-foreground underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50', FOCUS);
  const content = <>{Icon && <Icon aria-hidden className="size-3" />}{children}</>;
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" aria-label={ariaLabel} className={className}>{content}</a>
  ) : (
    <button type="button" aria-label={ariaLabel} disabled={disabled} className={className} onClick={onClick}>{content}</button>
  );
}
