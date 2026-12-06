// Settings › Preferences › Temporary files: each session's scratch files in a folder of its own on disk, and the
// cleanup that moves a folder to a trash once its work is done (host agent-temp-api.ts). Like the session limits these
// settings live on the host and hold for every device. Top to bottom: the switch, the space used, what waits for the
// user's OK, the folders kept and why, the trash, then the cleanup's settings.
import { useEffect, useState, type ReactNode } from 'react';

import { openLinkedSession } from '@/components/app/usePushLinks';
import { formatSize } from '@/components/media/file-refs';
import { Button, Select, Switch } from '@/shared/view/ui';

import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsCard, { SettingsLoading } from '../SettingsCard';

type Settings = {
  enabled: boolean; graceHours: number; trashDays: number; dataDays: number; budgetGb: number; sessionWarnGb: number; confirmDeletes: boolean;
};
type KeepReason = 'task_unknown' | 'child_open' | 'in_use' | 'in_use_unknown' | 'unsaved' | 'unsaved_unknown';
// A folder no session owns is named by its folder; a session's by the session.
type Kept = { sessionId: string | null; folder?: string | null; title: string | null; taskId: string | null; bytes: number | null; reason: KeepReason; detail: string | null };
type TrashRow = {
  id: string; sessionId: string | null; title: string | null; bytes: number; movedAt: string; purgeAt: string; looksLikeData: boolean; kept: boolean; awaiting: boolean;
};
type Answer = {
  settings: Settings;
  usage: { sessionsBytes: number | null; trashBytes: number; budgetBytes: number; freeBytes: number | null; measuredAt: string | null };
  kept: Kept[];
  trash: TrashRow[];
  cleanup: { moves: boolean; why: 'os_unsupported' | 'disabled' | null };
};

const API = '/api/agent-temp';
const DAY = 24 * 60 * 60 * 1000;
const GB = 1024 ** 3;

/** Why a folder whose work is done stays, in the user's words. */
const KEPT_WHY: Record<KeepReason, string> = {
  task_unknown: 'its task could not be read',
  child_open: 'a session it started is still open',
  in_use: 'a program still uses it',
  in_use_unknown: 'could not tell whether a program uses it',
  unsaved: 'code changes not uploaded',
  unsaved_unknown: 'could not check it for work not uploaded',
};

const GRACE = [12, 24, 48, 72, 168];
const TRASH_DAYS = [1, 3, 7, 14, 30];
const DATA_DAYS = [1, 3, 7];
const BUDGET = [1, 2, 3, 5, 10, 20];
const WARN = [0, 0.5, 1, 2, 5];

/** Where a kept folder is moved to the trash on the user's word: by its session, else by its folder; null: neither known. */
const moveRoute = (folder: Kept): string | null => (folder.sessionId
  ? `${API}/sessions/${encodeURIComponent(folder.sessionId)}/trash`
  : folder.folder ? `${API}/folders/${encodeURIComponent(folder.folder)}/trash` : null);
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
const graceLabel = (hours: number) => (hours % 24 === 0 ? days(hours / 24) : `${hours} hours`);
const warnLabel = (gb: number) => (gb === 0 ? 'No notice' : `Notice at ${gb} GB`);
// A value set outside these lists still shows as itself.
const withValue = (options: number[], value: number) => (options.includes(value) ? options : [...options, value].sort((a, b) => a - b));

const budgetText = (bytes: number) => (bytes % GB === 0 ? `${bytes / GB} GB` : formatSize(bytes));
const percent = (part: number, whole: number) => `${Math.min(100, whole > 0 ? (part / whole) * 100 : 0)}%`;

const NO_ANSWER = 'The cockpit host did not answer. Try again.';

/** What the host said went wrong; null when it did not say. */
async function refusalOf(res: Response | null): Promise<{ code?: string; message?: string } | null> {
  const body = await res?.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
  return body?.error ?? null;
}

const post = (url: string, body: object) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

export default function TempFilesSection({ onCloseSettings }: { onCloseSettings?: () => void }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = async () => {
    const next = await fetch(API).then(async (res) => (res.ok ? await res.json() as Answer : null)).catch(() => null);
    if (next) setAnswer(next);
    else setUnreachable(true);
  };
  useEffect(() => { void read(); }, []);

  /** One action on the host, then the section read again; what went wrong stays shown until the next action. */
  const act = async (url: string, body: object) => {
    setProblem(null);
    setBusy(true);
    const res = await post(url, body);
    if (!res?.ok) {
      const refusal = await refusalOf(res);
      setProblem(refusal?.code === 'TARGET_EXISTS'
        ? 'Not restored: the session has a folder again. Move that one to the trash first, or keep both.'
        : refusal?.code === 'CLEANUP_UNSUPPORTED'
          ? 'Not deleted: this system cleans its temp space itself, and the cockpit deletes nothing here.'
          : refusal?.message ?? NO_ANSWER);
    } else {
      const answer = await res.json().catch(() => null) as { results?: Record<string, string> } | null;
      const failed = Object.values(answer?.results ?? {}).filter((outcome) => outcome === 'failed').length;
      if (failed > 0) setProblem(`${failed} ${failed === 1 ? 'folder' : 'folders'} could not be deleted and ${failed === 1 ? 'stays' : 'stay'} in the trash. Try again later.`);
    }
    await read();
    setBusy(false);
  };

  const change = async (patch: Partial<Settings>) => {
    setProblem(null);
    const res = await fetch(API, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).catch(() => null);
    if (res?.ok) {
      const { settings } = await res.json() as { settings: Settings };
      setAnswer((shown) => (shown ? { ...shown, settings } : shown));
      return;
    }
    setProblem(`Not saved: ${(await refusalOf(res))?.message ?? 'the cockpit host did not answer.'}`);
  };

  const openSession = (sessionId: string) => {
    onCloseSettings?.();
    void openLinkedSession(sessionId).catch(() => setProblem(NO_ANSWER));
  };

  const content = (): ReactNode => {
    if (!answer) {
      return unreachable
        ? <div role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">The cockpit host did not answer. Reopen Settings to try again.</div>
        : <SettingsLoading rows={3} label="Loading temporary files" />;
    }
    const { settings, usage, kept, trash, cleanup } = answer;
    const waiting = settings.confirmDeletes ? trash.filter((item) => item.awaiting) : [];
    const inTrash = trash.filter((item) => !waiting.includes(item));
    const now = Date.now();
    const select = (label: string, value: number, options: number[], text: (n: number) => string, key: keyof Settings, also?: (n: number) => Partial<Settings>) => (
      <Select
        value={value}
        onChange={(event) => { const n = Number(event.target.value); void change({ [key]: n, ...also?.(n) }); }}
        className="w-36"
        aria-label={label}
      >
        {withValue(options, value).map((n) => <option key={n} value={n}>{text(n)}</option>)}
      </Select>
    );
    const inTrashFor = (item: TrashRow) => days(Math.max(1, Math.floor((now - Date.parse(item.movedAt)) / DAY)));
    const goesIn = (item: TrashRow) => {
      const left = Math.ceil((Date.parse(item.purgeAt) - now) / DAY);
      return left > 0 ? `deleted in ${days(left)}` : 'deleted at the next cleanup';
    };
    const name = (title: string | null, sessionId: string | null) => title || (sessionId ? 'Session without a name' : 'Folder without a session');

    return (
      <SettingsCard divided>
        <SettingsRow
          label="Own folder per session"
          description="New sessions keep their scratch files on disk. Off: they use the system's temp space, as before. Folders already there stay as they are."
          inline
        >
          <Switch checked={settings.enabled} onChange={(enabled) => void change({ enabled })} ariaLabel="Own folder per session" />
        </SettingsRow>

        <Usage usage={usage} />

        {!cleanup.moves && (
          <div className="py-3 text-ui leading-4.5 text-(--color-v2-faint)">
            {cleanup.why === 'os_unsupported'
              ? 'Not active on this system: the system cleans its temp space here. Sessions get their own folder and you see the space used, but the cockpit moves and deletes nothing.'
              : 'Cleanup is off while new sessions use the system\'s temp space. Folders already here stay; nothing is moved or deleted. The trash below still works.'}
          </div>
        )}

        {waiting.length > 0 && (
          <div className="grid gap-2 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span role="status" className="text-body font-medium text-foreground">{waiting.length} {waiting.length === 1 ? 'folder' : 'folders'} waiting for your OK to delete</span>
              <Button size="sm" disabled={busy} onClick={() => void act(`${API}/purge`, { ids: waiting.map((item) => item.id) })}>
                Delete {waiting.length} {waiting.length === 1 ? 'folder' : 'folders'}
              </Button>
            </div>
            <div className="text-ui leading-4.5 text-(--color-v2-faint)">Their time in the trash is up, or the space is needed. They are deleted only on your word; not deleting keeps them in the trash.</div>
            <ItemList label="Waiting for your OK">
              {waiting.map((item) => (
                <Item
                  key={item.id}
                  name={name(item.title, item.sessionId)}
                  why={[formatSize(item.bytes), item.looksLikeData ? 'holds data files' : null, `in the trash ${inTrashFor(item)}`]}
                >
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(`${API}/trash/${encodeURIComponent(item.id)}/restore`, {})}>Restore</Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(`${API}/purge`, { ids: [item.id] })}>Delete</Button>
                </Item>
              ))}
            </ItemList>
          </div>
        )}

        {kept.length > 0 && (
          <div className="py-2.5">
            <h4 className="text-ui font-semibold text-(--color-v2-faint)">Kept folders · {kept.length}</h4>
            <div className="mt-0.5 text-ui leading-4.5 text-(--color-v2-faint)">Their work is done, but the cleanup keeps them. The reason says why.</div>
            <ItemList label="Kept folders">
              {kept.map((folder, index) => {
                const route = folder.reason === 'unsaved' ? moveRoute(folder) : null;
                return (
                  <Item
                    key={folder.sessionId ?? folder.folder ?? `folder-${index}`}
                    name={name(folder.title, folder.sessionId)}
                    why={[folder.bytes === null ? 'size not known' : formatSize(folder.bytes), folder.reason === 'unsaved' ? folder.detail ?? KEPT_WHY.unsaved : KEPT_WHY[folder.reason]]}
                  >
                    {folder.sessionId && (
                      <Button variant="ghost" size="sm" onClick={() => openSession(folder.sessionId!)}>{folder.taskId ? 'Open task' : 'Open session'}</Button>
                    )}
                    {route && (
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(route, {})}>Move to trash anyway</Button>
                    )}
                  </Item>
                );
              })}
            </ItemList>
          </div>
        )}

        {inTrash.length > 0 && (
          <div className="py-2.5">
            <h4 className="text-ui font-semibold text-(--color-v2-faint)">Trash · {inTrash.length}</h4>
            <ItemList label="Trash">
              {inTrash.map((item) => (
                <Item
                  key={item.id}
                  name={name(item.title, item.sessionId)}
                  why={[formatSize(item.bytes), item.looksLikeData && !item.kept ? 'holds data files' : null, item.kept ? 'kept by you' : goesIn(item)]}
                >
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(`${API}/trash/${encodeURIComponent(item.id)}/keep`, { kept: !item.kept })}>
                    {item.kept ? 'Stop keeping' : 'Keep'}
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(`${API}/trash/${encodeURIComponent(item.id)}/restore`, {})}>Restore</Button>
                </Item>
              ))}
            </ItemList>
          </div>
        )}

        {cleanup.moves && trash.length === 0 && kept.length === 0 && (
          <div className="py-3 text-ui leading-4.5 text-(--color-v2-faint)">
            Nothing in the trash and nothing waiting. A session&apos;s folder lands here {graceLabel(settings.graceHours)} after its work is done.
          </div>
        )}

        {problem && <div role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{problem}</div>}

        <SettingsRow label="Clear after" description="How long a session is put away before its folder may go to the trash.">
          {select('Clear after', settings.graceHours, GRACE, graceLabel, 'graceHours')}
        </SettingsRow>
        <SettingsRow label="Keep in trash" description="Folders with data files (databases, exports, mail) go sooner.">
          {select('Keep in trash', settings.trashDays, TRASH_DAYS, days, 'trashDays', (n) => (settings.dataDays > n ? { dataDays: n } : {}))}
          {select('Keep data files in trash', settings.dataDays, withValue(DATA_DAYS, settings.dataDays).filter((n) => n <= settings.trashDays), (n) => `Data: ${days(n)}`, 'dataDays')}
        </SettingsRow>
        <SettingsRow
          label="Space for all folders"
          description={`Near this, the oldest trash goes first. ${settings.sessionWarnGb > 0 ? `One session over ${settings.sessionWarnGb} GB gets a notice, never a stop.` : 'No notice for a single session.'}`}
        >
          {select('Space for all folders', settings.budgetGb, BUDGET, (n) => `${n} GB`, 'budgetGb')}
          {select('Notice when one session passes', settings.sessionWarnGb, WARN, warnLabel, 'sessionWarnGb')}
        </SettingsRow>
        <SettingsRow label="Ask before deleting" description="The trash waits for your OK before anything is deleted for good." inline>
          <Switch checked={settings.confirmDeletes} onChange={(confirmDeletes) => void change({ confirmDeletes })} ariaLabel="Ask before deleting" />
        </SettingsRow>
      </SettingsCard>
    );
  };

  return (
    <SettingsSection title="Temporary files" description="Each session's scratch files, kept on disk in a folder of its own and cleared when its work is done.">
      {content()}
    </SettingsSection>
  );
}

/** Space used: the session folders and the trash against the budget, and what is free on the disk. */
function Usage({ usage }: { usage: Answer['usage'] }) {
  const sessions = usage.sessionsBytes;
  const used = (sessions ?? 0) + usage.trashBytes;
  const sessionsText = sessions === null ? 'not all could be measured' : formatSize(sessions);
  return (
    <div className="grid gap-1.5 py-2.5">
      <div className="flex flex-wrap justify-between gap-2">
        <span className="text-body font-medium text-foreground">Space used</span>
        <span className="text-body tabular-nums text-foreground">{sessions === null ? 'at least ' : ''}{formatSize(used)} of {budgetText(usage.budgetBytes)}</span>
      </div>
      <div
        role="img"
        aria-label={`${sessions === null ? 'Session folders not all measured' : `${formatSize(sessions)} in session folders`}, ${formatSize(usage.trashBytes)} in the trash, of ${budgetText(usage.budgetBytes)}`}
        className="flex h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <span className="h-full bg-foreground" style={{ width: percent(sessions ?? 0, usage.budgetBytes) }} />
        <span className="h-full bg-border-strong" style={{ width: percent(usage.trashBytes, usage.budgetBytes) }} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-ui tabular-nums text-muted-foreground">
        <Legend tone="bg-foreground">Sessions {sessionsText}</Legend>
        <Legend tone="bg-border-strong">Trash {formatSize(usage.trashBytes)}</Legend>
        {usage.freeBytes !== null && <Legend tone="bg-muted">Free on disk {formatSize(usage.freeBytes)}</Legend>}
      </div>
    </div>
  );
}

function Legend({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={`size-2 rounded-xs ${tone}`} />
      <span>{children}</span>
    </span>
  );
}

function ItemList({ label, children }: { label: string; children: ReactNode }) {
  return <ul aria-label={label} className="mt-1 grid">{children}</ul>;
}

/** A folder: its session's name, its size and why in one faint line, its actions on the right (under it on a phone). */
function Item({ name, why, children }: { name: string; why: Array<string | null>; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-border py-2 last:border-b-0 max-sm:grid-cols-1">
      <div className="min-w-0">
        <div className="truncate text-body font-medium text-foreground" title={name}>{name}</div>
        <div data-why className="text-ui leading-4.5 tabular-nums text-(--color-v2-faint)">{why.filter(Boolean).join(' · ')}</div>
      </div>
      <div className="flex flex-wrap justify-end gap-1.5 max-sm:justify-start">{children}</div>
    </li>
  );
}
