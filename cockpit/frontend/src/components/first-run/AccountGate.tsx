// An installed cockpit runs only with an EML account login (the host's
// account gate). While the host says it is locked, the page shows the sign-in
// of Settings › Account and nothing else; once the login is confirmed, the
// cockpit. The host enforces the lock itself, so an unreachable host is left
// to the cockpit's own error states. On a fresh home it comes before the
// first-run setup (the setup server answers the account routes), as its first
// step: nobody without an invite makes a brain.
import { useEffect, useState, type ReactNode } from 'react';

import { setupStatus, stepLabel } from '@/components/first-run/FirstRun';
import { useAccount } from '@/components/settings/hooks/useAccount';
import { AccountCard } from '@/components/settings/view/tabs/AccountTab';

/** How often an open page asks whether the login still holds. */
const RECHECK_MS = 5 * 60_000;

export function AccountGate({ children }: { children: ReactNode }) {
  const account = useAccount();
  const { status, failed, refresh } = account;
  // A fresh home: the sign-in is the first run's first step (the setup server answers GET /api/setup, setup.ts).
  const [firstRun, setFirstRun] = useState(false);
  const locked = status?.locked === true;
  useEffect(() => {
    if (!locked) return;
    setupStatus().then((setup) => setFirstRun(setup.needed === true)).catch(() => { /* the host, locked: no first run */ });
  }, [locked]);

  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  if (failed) return <>{children}</>;
  if (!status) return null;
  if (!status.locked) return <>{children}</>;
  return (
    <div className="flex min-h-full items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-md space-y-5 rounded-3xl border border-border bg-card p-6 shadow-card">
        <div className="space-y-1.5">
          {firstRun && <p className="text-caption text-muted-foreground">{stepLabel('account', true)}</p>}
          <h1 className="text-heading font-semibold">Sign in to EML</h1>
          <p className="text-ui text-muted-foreground">
            This cockpit runs with an EML account. Accounts are invite-only during the beta. Sign in with your
            email; the code arrives by mail.
          </p>
        </div>
        <AccountCard account={account} />
      </div>
    </div>
  );
}
