// The move of the agents into environments of their own, then to one folder per subscription (host GET
// /api/runtime-migration, lib/runtime-migration.ts), over the panes in every space. Applied: what changed, with the full
// report one click away; for the subscription folders (and alpha.1's account folders), one line per subscription that
// is not signed in now (read live), each with its sign-in right there; dismissed once, it stays away. Not finished
// (planned, with problems): the host's words why. Failed: why. Nothing takes it back: the way back is the backup made
// before the update.
import { useState } from 'react';
import { Boxes, KeyRound } from 'lucide-react';

import AgentSignIn from '@/components/sign-in/AgentSignIn';
import { usePaletteOps } from '@/contexts/PaletteOpsContext';
import { cliLabel, namesInWords, useRuntimeMigration, type MovedAccount, type RuntimeMigration, type SubscriptionFolder } from '@/lib/runtime-migration';
import { signInCheckOf, useBrowserSubscriptionSignIn } from '@/lib/subscriptions';
import { cn } from '@/lib/utils';
import { HUE } from '@/shared/view/ui';
import { Banner, BannerLink } from './Banner';

export default function RuntimeMigrationBanner() {
  const { data } = useRuntimeMigration();
  if (!data) return null;
  if (data.state === 'applied' && data.subscriptions.length > 0) return <SubscriptionFolders migration={data} />;
  if (data.state === 'applied' && data.accounts.length > 0) return <AccountsMoved migration={data} />;
  if (data.state === 'applied') return <Applied migration={data} />;
  if (data.state === 'failed') return <Failed migration={data} />;
  if (data.state === 'planned' && data.problems.length > 0) return <NotDone migration={data} />;
  return null;
}

function Problems({ problems }: { problems: string[] }) {
  if (problems.length === 0) return null;
  return (
    <ul className={cn('mt-1.5 text-ui leading-4.5', HUE.stopped.ink)}>
      {problems.map((problem) => <li key={problem}>{problem}</li>)}
    </ul>
  );
}

const KIND_WORDS: Record<'A' | 'B' | 'C', string> = {
  A: 'its folders stay in place',
  B: 'new folders of its own',
  C: 'its settings brought up to date',
};

function Applied({ migration }: { migration: RuntimeMigration }) {
  const { openSettings } = usePaletteOps();
  const [report, setReport] = useState(false);
  const needSignIn = migration.agents.filter((a) => a.signInNeeded.length > 0);
  const moved = migration.agents.map((a) => a.name);
  const summary = [
    moved.length > 0 ? `${namesInWords(moved)} moved` : null,
    migration.memoryNotes > 0 ? `${migration.memoryNotes} memory ${migration.memoryNotes === 1 ? 'note' : 'notes'} imported into the brain` : null,
  ].filter(Boolean).join('; ');
  const signIn = () => {
    openSettings('subscriptions');
  };

  return (
    <Banner
      // Only a needed sign-in or a problem asks for attention; otherwise it is news, in grey.
      tone={needSignIn.length > 0 || migration.problems.length > 0 ? 'info' : 'success'}
      icon={Boxes}
      dismissKey={`runtime-migration:applied:${migration.at ?? ''}`}
      actions={<BannerLink onClick={() => setReport((open) => !open)}>{report ? 'Hide report' : 'Show report'}</BannerLink>}
      below={(
        <div className="pl-6.5">
          {summary && <p className="text-ui leading-4.5 text-muted-foreground">{summary}.</p>}
          {needSignIn.length > 0 && (
            <ul className="mt-1.5 space-y-1">
              {needSignIn.map((agent) => (
                <li key={agent.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
                  <span className="min-w-0">
                    <KeyRound aria-hidden className={cn('mr-1.5 inline size-3.5 align-text-bottom', HUE.warn.ink)} />
                    {agent.name} needs a sign-in to {namesInWords(agent.signInNeeded.map(cliLabel))} in its new folders.
                  </span>
                  <BannerLink onClick={signIn}>Sign in {agent.name}</BannerLink>
                </li>
              ))}
            </ul>
          )}
          <Problems problems={migration.problems} />
          {report && (
            <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-ui leading-4.5 text-muted-foreground">
              {migration.agents.map((agent) => (
                <div key={agent.id}>
                  <span className="font-medium text-foreground">{agent.name}</span>: {KIND_WORDS[agent.kind]}
                  <div className="font-code break-all">{agent.from} → {agent.to}</div>
                </div>
              ))}
              {migration.unmatched.length > 0 && <p>Not matched to a space, left where they were: {migration.unmatched.join(', ')}.</p>}
            </div>
          )}
        </div>
      )}
    >
      Your agents now run in their own environments.
    </Banner>
  );
}

/** The browser sign-ins moved into account folders of their own: what changed, and who has to sign in once more. */
function AccountsMoved({ migration }: { migration: RuntimeMigration }) {
  const [report, setReport] = useState(false);
  const predicted = migration.accounts.some((account) => account.signInNeeded);
  return (
    <Banner
      tone={predicted || migration.problems.length > 0 ? 'info' : 'success'}
      icon={Boxes}
      dismissKey={`runtime-migration:accounts:${migration.at ?? ''}`}
      actions={<BannerLink onClick={() => setReport((open) => !open)}>{report ? 'Hide report' : 'Show report'}</BannerLink>}
      below={(
        <div className="pl-6.5">
          <ul className="space-y-1">
            {/* One sign-in per subscription: its one folder serves every agent that moved one of it. */}
            {migration.accounts.filter((account, index, all) => account.cli !== 'qwen' && all.findIndex((other) => other.subscription === account.subscription) === index).map((account) => (
              <AccountSignIn key={`${account.cli}:${account.subscription}`} account={account} />
            ))}
          </ul>
          <Problems problems={migration.problems} />
          {report && (
            <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-ui leading-4.5 text-muted-foreground">
              {migration.accounts.map((account) => (
                <div key={`${account.agent}:${account.cli}:${account.subscription}`}>
                  <span className="font-medium text-foreground">{account.agentName}</span>, {cliLabel(account.cli)}: {account.name}
                  {account.moved ? '' : ' (not moved)'}
                  <div className="font-code break-all">{account.from} → {account.to}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    >
      Your browser sign-ins now have account folders of their own. Each space runs on the subscription it is added to in Settings › Subscriptions &amp; APIs.
    </Banner>
  );
}

/** One folder per subscription: what changed in one sentence, and which subscription has to be signed in once more. */
function SubscriptionFolders({ migration }: { migration: RuntimeMigration }) {
  const [report, setReport] = useState(false);
  const predicted = migration.subscriptions.filter((sub) => sub.signInNeeded && sub.agent !== null && sub.cli !== 'qwen');
  return (
    <Banner
      tone={predicted.length > 0 || migration.problems.length > 0 ? 'info' : 'success'}
      icon={Boxes}
      dismissKey={`runtime-migration:subscriptions:${migration.at ?? ''}`}
      actions={<BannerLink onClick={() => setReport((open) => !open)}>{report ? 'Hide report' : 'Show report'}</BannerLink>}
      below={(
        <div className="pl-6.5">
          <ul className="space-y-1">
            {predicted.map((sub) => <SubscriptionSignIn key={sub.subscription} sub={sub} />)}
          </ul>
          <Problems problems={migration.problems} />
          {report && (
            <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-ui leading-4.5 text-muted-foreground">
              {migration.subscriptions.map((sub) => (
                <div key={sub.subscription}>
                  <span className="font-medium text-foreground">{sub.name}</span>, {cliLabel(sub.cli)}
                  <div className="font-code break-all">{sub.dir}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    >
      Your Claude Code, Codex and Qwen Code sign-ins now live in one place per account, shared by every space that uses it (Settings › Subscriptions & APIs). {predicted.length > 0 ? 'Sign in once more to each account below; your chats are kept.' : 'Your chats are kept.'} Copies of your brains from before their migration are in backups/pre-migration in your cockpit home.
    </Banner>
  );
}

/** One subscription folder with a space on it, read live: its sign-in only while the CLI says it is not signed in. */
function SubscriptionSignIn({ sub }: { sub: SubscriptionFolder }) {
  const cli = sub.cli === 'codex' ? 'codex' : 'claude';
  const status = useBrowserSubscriptionSignIn(cli, sub.subscription);
  if (signInCheckOf(status) !== 'signed-out') return null;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
      <span className="min-w-0">
        <KeyRound aria-hidden className={cn('mr-1.5 inline size-3.5 align-text-bottom', HUE.warn.ink)} />
        Sign in once more to {sub.name}
      </span>
      <AgentSignIn
        provider={cli}
        subscription={sub.subscription}
        quiet
        ariaLabel={`Sign in to ${sub.name}`}
        onDone={() => void status.refetch()}
      />
    </li>
  );
}

/** One moved account's subscription, read live: its one sign-in, for every agent on it, only while the CLI says it is not signed in. */
function AccountSignIn({ account }: { account: MovedAccount }) {
  const cli = account.cli === 'codex' ? 'codex' : 'claude';
  const status = useBrowserSubscriptionSignIn(cli, account.subscription);
  if (signInCheckOf(status) !== 'signed-out') return null;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
      <span className="min-w-0">
        <KeyRound aria-hidden className={cn('mr-1.5 inline size-3.5 align-text-bottom', HUE.warn.ink)} />
        Sign in once more to {account.name}
      </span>
      <AgentSignIn
        provider={cli}
        subscription={account.subscription}
        quiet
        ariaLabel={`Sign in to ${account.name}`}
        onDone={() => void status.refetch()}
      />
    </li>
  );
}

/** Not done, with the host's words why: it waits for something, or a run was cut off and the next start goes on. */
function NotDone({ migration }: { migration: RuntimeMigration }) {
  return (
    <Banner tone="info" icon={Boxes} below={<div className="pl-6.5"><Problems problems={migration.problems} /></div>}>
      The move to own environments has not finished.
    </Banner>
  );
}

function Failed({ migration }: { migration: RuntimeMigration }) {
  return (
    <Banner tone="destructive" icon={Boxes} dismissKey={`runtime-migration:failed:${migration.at ?? ''}`} below={<div className="pl-6.5"><Problems problems={migration.problems} /></div>}>
      The move to own environments stopped.
    </Banner>
  );
}
