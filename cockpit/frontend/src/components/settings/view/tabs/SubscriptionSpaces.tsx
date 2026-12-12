// Settings › Subscriptions & APIs: which spaces run on a subscription, and the sign-ins that takes. The list of spaces
// ("Add spaces", and step 2 of adding one), the sign-in a browser subscription needs first (one per subscription:
// its one folder on this computer serves every agent and space on it, and no agent is named), the flow that adds a
// browser sign-in (Name → Spaces → Sign in, saved only once the sign-in is done), and the line that stands in for a
// Codex sign-in while Codex is not installed. A space changes with one PATCH /api/spaces/:id (setSpaceSubscriptions).
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';

import AgentSignIn from '@/components/sign-in/AgentSignIn';
import { useProviders, useRuntimeAction } from '@/lib/providers';
import {
  CLI_NAMES, HostError, browserSignInQuery, setSpaceSubscriptions, signInCheckOf, subscriptionsKey, useAddSubscription, useRemoveSubscription,
  useSubscriptions,
  type SpaceUse, type Subscription, type SubscriptionCli,
} from '@/lib/subscriptions';
import { cn } from '@/lib/utils';
import { loadSpaces, spaceRuns, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { Button, Input, LINK } from '@/shared/view/ui';

const FIELD = 'flex flex-col gap-1 text-ui text-muted-foreground';
/** What the name of a subscription is for, under its field. */
const NAME_HINT = 'What this page and Settings › Spaces call it.';
const EMPTY_USE: SpaceUse = { claude: null, codex: null, qwen: null };
const BOX = 'flex max-w-full flex-col rounded-lg border border-border bg-card';

export function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{children}</p>;
}

/** What a space runs on for a tool, as the lists say it ("no Claude Code subscription yet"). */
export const SUB_WORD: Record<SubscriptionCli, string> = { claude: 'Claude Code subscription', codex: 'Codex subscription', qwen: 'Qwen Code API' };

/** Names as a sentence says them: "Main", "Main and test 2", "Main, test 2 and Research". */
export const namesInWords = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');

/** A space's subscriptions with one tool's changed: what the host is sent. */
export const withUse = (space: SpaceInfo, cli: SubscriptionCli, id: string | null): SpaceUse => ({ ...EMPTY_USE, ...space.use, [cli]: id });

/**
 * Why a space's subscriptions can't be sent as they are: the host takes the whole choice, and an old sign-in of its
 * agent ('own') on another tool is never sent back; null when they can.
 */
export function oldSignInProblem(space: SpaceInfo, cli: SubscriptionCli): string | null {
  const old = (Object.keys(CLI_NAMES) as SubscriptionCli[]).find((other) => other !== cli && space.use?.[other] === 'own');
  return old ? `${space.name} still has an old sign-in for ${CLI_NAMES[old]}. Pick a ${SUB_WORD[old]} for it first.` : null;
}

/** Why the host refused a change of a space's subscriptions, in plain words. */
export function changeProblem(space: string, err: unknown): string {
  const code = err instanceof HostError ? err.code : null;
  if (code === 'SESSIONS_RUNNING') return `Sessions are running in ${space}. Stop them first, then try again.`;
  if (code === 'SWITCHING') return `${space} is switching subscriptions. Try again in a moment.`;
  return (err as Error).message || 'The cockpit host is not reachable.';
}

/** Reads the subscriptions, the spaces and the sign-ins again, after a space's subscriptions changed. */
export function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: subscriptionsKey }),
    qc.invalidateQueries({ queryKey: ['browser-subscription-sign-in'] }),
    loadSpaces(),
  ]);
}

type Refusal = { message: string };

/** Puts spaces on a subscription, one change each: what the host refused per space, and the spaces whose chats stayed. */
async function putOn(spaces: SpaceInfo[], cli: SubscriptionCli, id: string): Promise<{ added: string[]; refusals: Record<string, Refusal>; kept: string[] }> {
  const refusals: Record<string, Refusal> = {};
  const added: string[] = [];
  const kept: string[] = [];
  for (const space of spaces) {
    const old = oldSignInProblem(space, cli);
    if (old) { refusals[space.id] = { message: old }; continue; }
    try {
      const result = await setSpaceSubscriptions(space.id, withUse(space, cli, id));
      added.push(space.id);
      if ((result?.kept ?? 0) > 0) kept.push(space.name);
    } catch (err) {
      refusals[space.id] = { message: changeProblem(space.name, err) };
    }
  }
  return { added, refusals, kept };
}

/** A hint while a name is typed that differs from another subscription's only in case; null otherwise. */
export function caseTwinHint(name: string, others: ReadonlyArray<Pick<Subscription, 'name'>>): string | null {
  const typed = name.trim();
  const twin = typed ? others.find((sub) => sub.name !== typed && sub.name.toLowerCase() === typed.toLowerCase()) : undefined;
  return twin ? `“${twin.name}” differs from this name only in case.` : null;
}

/** The name field of the add forms: required, with what it is for, or a hint when another differs only in case. */
export function NameField({ value, onChange, disabled, placeholder }: { value: string; onChange: (value: string) => void; disabled?: boolean; placeholder: string }) {
  const id = useId();
  const { data: subs } = useSubscriptions();
  const twin = caseTwinHint(value, subs ?? []);
  return (
    <div className={FIELD}>
      <label htmlFor={id}>Name</label>
      <Input id={id} aria-describedby={`${id}-hint`} value={value} onChange={(e) => onChange(e.target.value)} maxLength={80} autoComplete="off" disabled={disabled} placeholder={placeholder} />
      <span id={`${id}-hint`} className="text-(--color-v2-faint)">{twin ?? NAME_HINT}</span>
    </div>
  );
}

/** Whether Codex is not set up in this cockpit (its runtime has no version): no Codex sign-in can run then. */
export function useCodexMissing(): boolean {
  const { data } = useProviders();
  const codex = data?.find((provider) => provider.id === 'codex');
  return !!codex && !codex.runtime?.current;
}

/** The line that stands in for every Codex sign-in while Codex is not installed, with the setup Settings › About runs. */
export function CodexMissing() {
  const setUp = useRuntimeAction('codex');
  return (
    <div className="py-2.5">
      <div role="status" className="flex flex-wrap items-center gap-2 text-ui text-foreground">
        <TriangleAlert aria-hidden className="size-3.5 flex-shrink-0 text-warn-ink" />
        <span className="min-w-0">Codex isn't installed in this cockpit yet. Spaces can't start Codex sessions until it is.</span>
        <Button variant="outline" size="sm" loading={setUp.isPending} onClick={() => setUp.mutate({ check: true })}>Set up Codex</Button>
      </div>
      {setUp.isError && <Problem>{setUp.error.message}</Problem>}
    </div>
  );
}

/**
 * A browser sign-in whose state is not known: the CLI could not say, or the check failed. Nothing is wrong that the
 * user did, so it is a quiet line, not a warning, with a way to check again; no sign-in is offered for it.
 */
export function SignInUnchecked({ name, onRetry, checking }: { name: string; onRetry: () => void; checking: boolean }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground">
      <span className="min-w-0">{`Could not check whether ${name} is signed in on this computer.`}</span>
      <Button variant="outline" size="sm" loading={checking} onClick={onRetry}>Retry</Button>
    </div>
  );
}

/**
 * The one sign-in of a browser subscription, for the spaces that should run on it: what it is for, then the sign-in
 * steps; what goes wrong is said under it. While Codex is missing, its line instead.
 */
function SignInBlock({ sub, forWhat, onDone }: { sub: Pick<Subscription, 'id' | 'name' | 'cli'>; forWhat: string; onDone: () => void }) {
  const codexMissing = useCodexMissing();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2 text-ui text-foreground">
      <p className="text-body font-medium">{`Sign in to ${sub.name}`}</p>
      <p className="text-muted-foreground">{forWhat}</p>
      {sub.cli === 'codex' && codexMissing ? <CodexMissing /> : (
        <>
          <AgentSignIn
            provider={sub.cli as 'claude' | 'codex'}
            subscription={sub.id}
            quiet
            ariaLabel={`Sign in to ${sub.name}`}
            onProblem={setProblem}
            onDone={onDone}
          />
          {problem && <Problem>{problem}</Problem>}
        </>
      )}
    </div>
  );
}

/** The spaces that can run (an agent of their own runtime) and are not on it yet. */
const candidatesFor = (spaces: SpaceInfo[], cli: SubscriptionCli, id: string | null) =>
  spaces.filter((space) => space.agent && spaceRuns(space) && (id === null || space.use?.[cli] !== id));

/** The options of a list of spaces with what each runs on for the tool now, and under them what checking them does. */
function SpaceChoice({ cli, name, candidates, subs, checked, toggle, busy, refused }: {
  cli: SubscriptionCli; name: string; candidates: SpaceInfo[]; subs: Subscription[]; checked: ReadonlySet<string>;
  toggle: (id: string) => void; busy: boolean; refused: Record<string, Refusal>;
}) {
  const runsOn = (space: SpaceInfo) => runsOnNow(space, cli, subs);
  const hint = (space: SpaceInfo): string => {
    const now = runsOn(space);
    if (!now) return `· no ${SUB_WORD[cli]} yet`;
    return checked.has(space.id) ? `· switches from ${now}` : `· runs on ${now}`;
  };
  const picked = candidates.filter((space) => checked.has(space.id));
  return (
    <>
      {candidates.length === 0 && <p className="py-1 text-ui text-(--color-v2-faint)">No other space can run on it: a space needs an agent with a runtime of its own.</p>}
      {candidates.map((space) => {
        const refusal = refused[space.id];
        return (
          <div key={space.id}>
            <label className="flex min-h-(--target-comfortable) items-center gap-2.5 text-ui text-foreground">
              <input
                type="checkbox"
                className="size-4 flex-shrink-0 accent-foreground"
                checked={checked.has(space.id)}
                disabled={busy}
                onChange={() => toggle(space.id)}
              />
              <span className="min-w-0">{space.name}<span className="ml-1.5 text-(--color-v2-faint)">{hint(space)}</span></span>
            </label>
            {refusal && <div className="pb-1 pl-6.5"><Problem>{refusal.message}</Problem></div>}
          </div>
        );
      })}
      {picked.length > 0 && (
        <div data-effect className="space-y-0.5 pt-2 text-ui text-foreground">
          {picked.map((space) => {
            const now = runsOn(space);
            return (
              <p key={space.id}>
                <strong className="font-semibold">{space.name}</strong>
                {now ? ` switches from ${now} to ${name}.` : ` starts running on ${name}.`}
              </p>
            );
          })}
        </div>
      )}
    </>
  );
}

/** What a space runs on for a tool now: a subscription's name, its old sign-in, or null for nothing. */
function runsOnNow(space: SpaceInfo, cli: SubscriptionCli, subs: Subscription[]): string | null {
  const now = space.use?.[cli] ?? null;
  return now === 'own' ? 'its old sign-in' : subs.find((item) => item.id === now)?.name ?? null;
}

const useToggle = () => {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setChecked((now) => {
    const next = new Set(now);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return [checked, setChecked, toggle] as const;
};

/**
 * Which spaces should run on a subscription: the other spaces that can run, each with what it runs on for that tool
 * now, and under them what checking them does. One change per checked space; what the host refuses is said next to
 * that space, which stays checked. On a browser sign-in its state is asked once, for the subscription (its one folder
 * serves every agent and space on it): signed in, every checked space switches with the button; not signed in, its one
 * sign-in is right here and every checked space switches as soon as that is done. A state that can't be read is said,
 * with a way to check again: no sign-in is offered and nothing switches until it is known.
 */
export function AddSpaces({ sub, onClose, onKept }: { sub: Pick<Subscription, 'id' | 'name' | 'cli' | 'kind'>; onClose: () => void; onKept: (names: string[]) => void }) {
  const refresh = useRefresh();
  const subs = useSubscriptions().data ?? [];
  const spaces = useSpaces();
  const cli = sub.cli;
  const browser = sub.kind === 'signin' && cli !== 'qwen';
  const candidates = candidatesFor(spaces, cli, sub.id);
  const [checked, setChecked, toggle] = useToggle();
  const [refused, setRefused] = useState<Record<string, Refusal>>({});
  const [busy, setBusy] = useState(false);
  const picked = candidates.filter((space) => checked.has(space.id));
  const state = useQuery(browserSignInQuery(cli, browser ? sub.id : null));
  const check = signInCheckOf(state);
  const needsSignIn = browser && picked.length > 0 && check === 'signed-out';
  // The CLI could not say, or the check failed: asking for a sign-in that may be there would mislead.
  const unknown = browser && picked.length > 0 && check === 'unknown';
  // Until the sign-in state is known, nothing switches on a browser sign-in.
  const ready = !browser || check === 'signed-in' ? picked : [];

  const switching = ready.some((space) => runsOnNow(space, cli, subs) !== null);
  const count = ready.length;
  const label = count === 0 ? 'Use in spaces' : `${switching ? 'Switch' : 'Use in'} ${count} ${count === 1 ? 'space' : 'spaces'}`;

  const apply = async (which: SpaceInfo[]) => {
    setBusy(true);
    const { added, refusals, kept } = await putOn(which, cli, sub.id);
    if (added.length) await refresh();
    if (kept.length) onKept(kept);
    const left = [...checked].filter((id) => !added.includes(id));
    if (Object.keys(refusals).length === 0 && left.length === 0) { onClose(); return; }
    setBusy(false);
    setRefused((now) => ({ ...now, ...refusals }));
    setChecked(new Set(left));
  };

  return (
    <div role="group" aria-label={`Add spaces to ${sub.name}`} className={cn(BOX, 'px-3 py-2.5 md:max-w-md')}>
      <p className="pb-1 text-ui text-muted-foreground">{`Which spaces should run on ${sub.name}?`}</p>
      <SpaceChoice cli={cli} name={sub.name} candidates={candidates} subs={subs} checked={checked} toggle={toggle} busy={busy} refused={refused} />
      {unknown && <div className="pt-2.5"><SignInUnchecked name={sub.name} onRetry={() => void state.refetch()} checking={state.isFetching} /></div>}
      {needsSignIn && (
        <div className="pt-2.5">
          <SignInBlock
            sub={sub}
            forWhat={`${namesInWords(picked.map((space) => space.name))} ${picked.length === 1 ? 'switches' : 'switch'} as soon as you finish.`}
            onDone={() => void apply(picked)}
          />
        </div>
      )}
      <div className="flex items-center gap-2 pt-2">
        {!needsSignIn && <Button size="sm" disabled={count === 0} loading={busy} onClick={() => void apply(ready)}>{label}</Button>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/** The steps of adding a browser sign-in: the one under way in the ink, those done with ✓. */
function Steps({ current }: { current: 1 | 2 | 3 }) {
  const names = ['Name', 'Spaces', 'Sign in'];
  return (
    <div aria-label={`Step ${current} of 3`} className="flex items-center gap-3 text-ui">
      {names.map((name, index) => (
        <span key={name} className="contents">
          {index > 0 && <span aria-hidden className="text-(--color-v2-faint)">›</span>}
          <span className={index + 1 === current ? 'font-medium text-foreground' : 'text-muted-foreground'}>{`${index + 1 < current ? '✓' : index + 1} ${name}`}</span>
        </span>
      ))}
    </div>
  );
}

/** What the one sign-in of a subscription serves: every space picked for it, whatever their agents. */
function servesLine(spaces: SpaceInfo[]): string {
  if (spaces.length === 1) return `For ${spaces[0].name}.`;
  return spaces.length === 2 ? 'One sign-in serves both spaces.' : `One sign-in serves all ${spaces.length} spaces.`;
}

/**
 * Adding a browser sign-in (Claude Code or Codex) as one flow: its name, the spaces that should run on it, and its one
 * sign-in (its one folder on this computer serves every agent and space on it). The subscription is made when the
 * sign-in starts (it lands in its folder); Cancel or Back takes it out again and ends an open sign-in. The spaces
 * switch only once the sign-in is done. Without spaces it is added as it is.
 */
export function BrowserSignInFlow({ cli, title, lead, placeholder, otherWays, onClose, onPending }: {
  cli: 'claude' | 'codex'; title: string; lead: string; placeholder: string; otherWays: React.ReactNode;
  onClose: () => void; onPending: (id: string | null) => void;
}) {
  const add = useAddSubscription();
  const remove = useRemoveSubscription();
  const refresh = useRefresh();
  const subs = useSubscriptions().data ?? [];
  const spaces = useSpaces();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState('');
  const [checked, , toggle] = useToggle();
  const [created, setCreated] = useState<Subscription | null>(null);
  const [refused, setRefused] = useState<Record<string, Refusal>>({});
  const [saving, setSaving] = useState(false);
  const candidates = candidatesFor(spaces, cli, null);
  const picked = candidates.filter((space) => checked.has(space.id));
  const trimmed = name.trim();

  // A subscription made for the sign-ins, while the flow is not done: taken out again when it goes away.
  const finished = useRef(false);
  const pending = useRef<string | null>(null);
  pending.current = finished.current ? null : created?.id ?? null;
  const pendingRef = useRef(onPending);
  pendingRef.current = onPending;
  useEffect(() => () => {
    if (pending.current) {
      void fetch(`/api/subscriptions/${encodeURIComponent(pending.current)}`, { method: 'DELETE' }).catch(() => {});
      pendingRef.current(null);
    }
  }, []);

  const takeBack = () => {
    if (created) remove.mutate(created.id);
    setCreated(null);
    onPending(null);
  };
  const cancel = () => { takeBack(); finished.current = true; onClose(); };
  const toSignIn = () => {
    add.mutate({ cli, kind: 'signin', name: trimmed }, {
      onSuccess: ({ subscription }) => { setCreated(subscription); onPending(subscription.id); setStep(3); },
    });
  };
  const withoutSpaces = () => add.mutate({ cli, kind: 'signin', name: trimmed }, { onSuccess: onClose });
  const signedIn = async () => {
    if (!created || picked.length === 0) return;
    setSaving(true);
    const { refusals } = await putOn(picked, cli, created.id);
    finished.current = true;
    await refresh();
    onPending(null);
    if (Object.keys(refusals).length === 0) { onClose(); return; }
    setSaving(false);
    setRefused(refusals);
  };
  const done = created !== null && Object.keys(refused).length > 0;
  // The picked spaces went away meanwhile (deleted, or no longer able to run): no sign-in for no space. Back to the
  // spaces, the subscription taken back, as Back does.
  const spaceless = step === 3 && created !== null && !done && !saving && picked.length === 0;
  const takeBackRef = useRef(takeBack);
  takeBackRef.current = takeBack;
  useEffect(() => {
    if (!spaceless) return;
    takeBackRef.current();
    setStep(2);
  }, [spaceless]);

  return (
    <div className={cn(BOX, 'my-2.5 gap-3 px-4 py-3.5')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-body font-medium text-foreground">{title}</div>
        <Steps current={step} />
      </div>
      {step === 1 && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (trimmed) setStep(2); }}>
          <p className="text-ui leading-4.5 text-muted-foreground">{lead}</p>
          <NameField value={name} onChange={setName} placeholder={placeholder} />
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={!trimmed}>Next</Button>
            <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>
          </div>
          {otherWays}
        </form>
      )}
      {step === 2 && (
        <>
          <div>
            <p className="pb-1 text-ui text-muted-foreground">{`Which spaces should run on ${trimmed}?`}</p>
            <SpaceChoice cli={cli} name={trimmed} candidates={candidates} subs={subs} checked={checked} toggle={toggle} busy={add.isPending} refused={{}} />
          </div>
          {add.isError && <Problem>{add.error.message}</Problem>}
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={picked.length === 0} loading={add.isPending} onClick={toSignIn}>Next: sign in</Button>
            <Button variant="ghost" size="sm" disabled={add.isPending} onClick={() => setStep(1)}>Back</Button>
            <Button variant="ghost" size="sm" disabled={add.isPending} onClick={cancel}>Cancel</Button>
          </div>
          <button type="button" className={cn(LINK, 'self-start text-left text-(--color-v2-faint)')} disabled={add.isPending} onClick={withoutSpaces}>
            Or add it without spaces for now; you can use it in a space later.
          </button>
        </>
      )}
      {step === 3 && created && (
        <>
          <p className="text-ui text-muted-foreground">
            {`${created.name} · Browser sign-in · for `}
            {picked.map((space, index) => (
              <span key={space.id}>{index > 0 && (index === picked.length - 1 ? ' and ' : ', ')}<span className="text-foreground">{space.name}</span></span>
            ))}
          </p>
          {done ? (
            <div className="space-y-1">
              {picked.filter((space) => refused[space.id]).map((space) => <Problem key={space.id}>{refused[space.id].message}</Problem>)}
              <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
            </div>
          ) : picked.length > 0 && (
            <SignInBlock sub={created} forWhat={servesLine(picked)} onDone={() => void signedIn()} />
          )}
          {!done && (
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" disabled={saving} onClick={() => { takeBack(); setStep(2); }}>Back</Button>
              <Button variant="ghost" size="sm" disabled={saving} onClick={cancel}>Cancel</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
