// @vitest-environment jsdom
// The rewind menu above the message box: step 1 lists the messages you sent, newest first, a queued one on top;
// step 2 says what goes back to before the one you picked. Keys as in a list, Esc one step back, × closes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { RewindMenu } from './RewindMenu';
import type { FileRestore, RewindPoint } from './rewind';

afterEach(cleanup);

const at = (hour: number, minute: number) => new Date(2026, 11, 7, hour, minute).toISOString();
const CHANGES: FileRestore = { state: 'changes', files: ['/work/scripts/hansa-open.ts', '/work/package.json'], insertions: 76, deletions: 3 };
const NONE: FileRestore = { state: 'none', files: [], insertions: 0, deletions: 0 };
const UNAVAILABLE: FileRestore = { state: 'unavailable', files: [], insertions: 0, deletions: 0 };
const POINTS: RewindPoint[] = [
  { id: 'u3', text: 'Good. Add the due dates as a column', time: at(8, 21), code: CHANGES },
  { id: 'u2', text: 'Write a script that lists the open invoices', time: at(8, 10), code: NONE },
  { id: 'u1', text: 'Morning. Anything urgent?', time: null, code: UNAVAILABLE },
];

function open(over: Partial<Parameters<typeof RewindMenu>[0]> = {}) {
  const props = {
    load: vi.fn(async () => ({ points: POINTS, more: false })),
    queued: [] as Array<{ id: string; text: string }>,
    initial: null as string | null,
    busy: false,
    error: null as string | null,
    preview: vi.fn(async (id: string): Promise<RewindPoint | null> => POINTS.find((point) => point.id === id) ?? null),
    onRestore: vi.fn(),
    onWithdraw: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  const view = render(<RewindMenu {...props} />);
  return { ...props, view };
}
const loaded = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const menu = () => screen.getByRole('dialog', { name: 'Rewind' });
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? menu(), { key });
const options = () => screen.getAllByRole('option');
const selected = () => options().find((option) => option.getAttribute('aria-selected') === 'true');

describe('the rewind menu, step 1', () => {
  it('says it loads, then lists your messages newest first with what restoring the files would do', async () => {
    open();
    expect(screen.getByRole('status').textContent).toContain('Loading your messages…');
    await loaded();
    expect(screen.getByRole('heading', { name: 'Rewind to before…' })).toBeTruthy();
    const rows = options();
    expect(rows.map((row) => row.textContent)).toEqual([
      'Good. Add the due dates as a column08:212 files to restore',
      'Write a script that lists the open invoices08:10No file changes since',
      'Morning. Anything urgent?Conversation only',
    ]);
    expect(selected()).toBe(rows[0]);
  });

  it('moves with ↑ ↓, opens with Enter, and Esc closes it', async () => {
    const { onClose } = open();
    await loaded();
    press('ArrowDown');
    expect(selected()?.textContent).toContain('Write a script');
    press('ArrowUp');
    press('ArrowUp');
    expect(selected()?.textContent).toContain('Good. Add');
    press('ArrowDown');
    press('Enter');
    expect(screen.getByRole('heading', { name: 'Rewind to before 08:10' })).toBeTruthy();
    press('Escape');
    expect(screen.getByRole('heading', { name: 'Rewind to before…' })).toBeTruthy();
    expect(selected()?.textContent).toContain('Write a script');
    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes with its × button', async () => {
    const { onClose } = open();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('puts a queued message on top, and Enter takes it back without a rewind', async () => {
    const { onWithdraw } = open({ queued: [{ id: 'q1', text: 'And use the customer number' }] });
    await loaded();
    expect(options()[0].textContent).toContain('And use the customer numberQueued, not sent yet');
    press('Enter');
    expect(onWithdraw).toHaveBeenCalledWith('q1');
  });

  it('says so when you have sent nothing yet', async () => {
    open({ load: vi.fn(async () => ({ points: [], more: false })) });
    await loaded();
    expect(screen.getByText('You haven\'t sent a message in this chat yet')).toBeTruthy();
    expect(screen.queryAllByRole('option')).toEqual([]);
  });

  it('says what went wrong when the list can\'t be loaded, and tries again', async () => {
    const load = vi.fn(async () => null as { points: RewindPoint[]; more: boolean } | null)
    open({ load });
    await loaded();
    expect(screen.getByRole('alert').textContent).toContain('Couldn\'t load your messages. Check the connection and try again.');
    load.mockResolvedValueOnce({ points: POINTS, more: false });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await loaded();
    expect(options()).toHaveLength(3);
  });

  it('loads older messages after the last one shown', async () => {
    const load = vi.fn(async (before?: string) => (before ? { points: [{ id: 'u0', text: 'Older', time: null, code: NONE }], more: false } : { points: POINTS, more: true }));
    open({ load });
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await loaded();
    expect(load).toHaveBeenLastCalledWith('u1');
    expect(options().map((row) => row.textContent?.slice(0, 5))).toEqual(['Good.', 'Write', 'Morni', 'Older']);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });
});

describe('a session that sleeps', () => {
  const asleep = POINTS.map((point) => ({ ...point, code: null }));

  it('lists the messages without what the files would do, and looks at the files of the one picked', async () => {
    const { preview } = open({ load: vi.fn(async () => ({ points: asleep, more: false })) });
    await loaded();
    expect(options().map((row) => row.textContent)).toEqual(['Good. Add the due dates as a column08:21', 'Write a script that lists the open invoices08:10', 'Morning. Anything urgent?']);
    fireEvent.click(options()[0]);
    expect(screen.getByRole('status').textContent).toBe('Checking the files…');
    await loaded();
    expect(preview).toHaveBeenCalledWith('u3');
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });

  it('offers the conversation and says why when the files can\'t be looked at', async () => {
    open({ load: vi.fn(async () => ({ points: asleep, more: false })), preview: vi.fn(async () => null) });
    await loaded();
    fireEvent.click(options()[0]);
    await loaded();
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByText('The files can\'t be checked right now, so only the conversation can go back.')).toBeTruthy();
  });
});

describe('the rewind menu, step 2', () => {
  const pick = async (index: number, over: Partial<Parameters<typeof RewindMenu>[0]> = {}) => {
    const props = open(over);
    await loaded();
    fireEvent.click(options()[index]);
    return props;
  };
  const radios = () => within(screen.getByRole('radiogroup', { name: 'What to restore' })).getAllByRole('radio');

  it('offers code and conversation as the usual choice when files changed, with the files and what is overwritten', async () => {
    await pick(0);
    expect(screen.getByText('Good. Add the due dates as a column', { selector: 'blockquote' })).toBeTruthy();
    expect(radios().map((radio) => radio.closest('label')?.querySelector('b')?.textContent)).toEqual(['Restore code and conversation · usual', 'Restore conversation', 'Restore code']);
    expect((radios()[0] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('list', { name: 'Files that go back' }).textContent).toContain('hansa-open.ts');
    expect(screen.getByText('+76 −3')).toBeTruthy();
    // The name tells the files apart, so it leads; the folder after it is what gets cut.
    expect(screen.getAllByRole('listitem').map((item) => item.firstElementChild?.textContent)).toEqual(['hansa-open.ts', 'package.json']);
    expect(screen.getAllByRole('listitem')[0].textContent).toBe('hansa-open.ts/work/scripts');
    expect(screen.getByText('Changes made to these files after 08:21, also yours, are overwritten. Files created since then are deleted.')).toBeTruthy();
  });

  it('keeps each part its height on a short screen: the step scrolls instead', async () => {
    await pick(0);
    const quote = screen.getByText('Good. Add the due dates as a column', { selector: 'blockquote' });
    expect(quote.parentElement?.className).toContain('[&>*]:shrink-0');
  });

  it('shows the files only while a choice restores them', async () => {
    await pick(0);
    fireEvent.click(radios()[1]);
    expect(screen.queryByRole('list', { name: 'Files that go back' })).toBeNull();
    fireEvent.click(radios()[2]);
    expect(screen.getByRole('list', { name: 'Files that go back' })).toBeTruthy();
  });

  it('offers only the conversation when no file changed', async () => {
    await pick(1);
    expect(radios()).toHaveLength(1);
    expect(radios()[0].closest('label')?.querySelector('b')?.textContent).toBe('Restore conversation');
  });

  it('says why the files can\'t go back for a session from before rewind', async () => {
    await pick(2);
    expect(screen.getByRole('heading', { name: 'Rewind to before this message' })).toBeTruthy();
    expect(screen.getByText('The files can\'t be restored: this session started before rewind was switched on.')).toBeTruthy();
    expect(radios()).toHaveLength(1);
  });

  it('restores what is chosen, and Back goes to the list', async () => {
    const { onRestore } = await pick(0);
    fireEvent.click(radios()[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(onRestore).toHaveBeenCalledWith(POINTS[0], 'code');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Rewind to before…' })).toBeTruthy();
  });

  it('can\'t restore twice while a restore runs, and shows why one failed', async () => {
    const { view, onRestore, ...props } = await pick(0);
    view.rerender(<RewindMenu {...props} onRestore={onRestore} busy error="Couldn't rewind: the agent took in another message during that turn. Nothing changed. Pick an earlier message." />);
    expect(screen.getByRole('button', { name: 'Restore' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('alert').textContent).toContain('Couldn\'t rewind: the agent took in another message during that turn.');
  });

  it('opens on the message it was asked for', async () => {
    open({ initial: 'u2' });
    await loaded();
    expect(screen.getByRole('heading', { name: 'Rewind to before 08:10' })).toBeTruthy();
  });
});
