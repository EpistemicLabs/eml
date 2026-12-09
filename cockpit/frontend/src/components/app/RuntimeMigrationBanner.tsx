// The move of the agents into environments of their own (host GET /api/runtime-migration, lib/runtime-migration.ts),
// over the panes in every space. Applied: what moved, the agents that need a sign-in in their new folders (each with
// a way into it in Settings › Agents), the memory notes imported and the problems, with the full report one click
// away; dismissed once, it stays away. Held: per space whose agent ran on two subscriptions, the choice between merging
// (the other subscription's chats continue on the agent's subscription) and splitting (a second agent keeps them); it stays
// until chosen. Not finished (planned, with problems): the host's words why. Failed: why. Undone: that it was, and
// that it won't run again by itself. Undo lives in Settings ›
// Agents. A refusal (a choice or an undo) shows the host's message.
import { useState } from 'react';
import { Boxes, KeyRound } from 'lucide-react';

import { showAgentInSettings } from '@/components/settings/hooks/useAgents';
import { usePaletteOps } from '@/contexts/PaletteOpsContext';
import { cliLabel, namesInWords, useMigrationDecision, useRuntimeMigration, type HeldSpace, type RuntimeMigration } from '@/lib/runtime-migration';
import { cn } from '@/lib/utils';
import { HUE } from '@/shared/view/ui';
import { Banner, BannerButton, BannerLink } from './Banner';

export default function RuntimeMigrationBanner() {
  const { data } = useRuntimeMigration();
  if (!data) return null;
  if (data.state === 'applied') return <Applied migration={data} />;
  if (data.state === 'held' && data.held.length > 0) return <Held held={data.held} />;
  if (data.state === 'failed') return <Failed migration={data} />;
  if (data.state === 'planned' && data.problems.length > 0) return <NotDone migration={data} />;
  if (data.state === 'undone') {
    return (
      <Banner tone="success" icon={Boxes} dismissKey={`runtime-migration:undone:${data.at ?? ''}`}>
        The move to own environments was undone. It won't run again by itself.
      </Banner>
    );
  }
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
  A: 'its folders moved',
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
  const signIn = (id: string) => {
    showAgentInSettings(id);
    openSettings('agents');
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
                  <BannerLink onClick={() => signIn(agent.id)}>Sign in {agent.name}</BannerLink>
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
              <p>Undo the move in Settings › Agents.</p>
            </div>
          )}
        </div>
      )}
    >
      Your agents now run in their own environments.
    </Banner>
  );
}

function Held({ held }: { held: HeldSpace[] }) {
  const decide = useMigrationDecision();
  return (
    <Banner
      tone="info"
      icon={Boxes}
      busy={decide.isPending}
      detail={decide.isError ? decide.error.message : undefined}
      below={(
        <ul className="mt-2 space-y-3 pl-6.5">
          {held.map((space) => {
            const others = namesInWords(space.logins.slice(1));
            return (
              <li key={space.space} className="text-ui leading-4.5">
                <p className="font-medium text-foreground">“{space.spaceName}” ran on two subscriptions, {namesInWords(space.logins)}. An agent now runs on one.</p>
                <p className="mt-0.5 text-muted-foreground">Merge: the chats on {others} continue on the agent's subscription ({space.logins[0]}).</p>
                <p className="text-muted-foreground">Split: a second agent keeps them, on {others}.</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-3">
                  <BannerButton ariaLabel={`Merge ${space.spaceName}`} disabled={decide.isPending} onClick={() => decide.mutate({ space: space.space, choice: 'merge' })}>Merge</BannerButton>
                  <BannerLink ariaLabel={`Split ${space.spaceName}`} disabled={decide.isPending} onClick={() => decide.mutate({ space: space.space, choice: 'split' })}>Split</BannerLink>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    >
      The move to own environments waits for your choice.
    </Banner>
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
