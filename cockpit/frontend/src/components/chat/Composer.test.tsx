// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const host = vi.hoisted(() => ({
  uploadChatFile: vi.fn<(sessionId: string, file: File, onProgress?: (fraction: number) => void) => { done: Promise<ChatFileUpload | null>; abort: () => void }>(),
  uploadPastedImage: vi.fn<(blob: Blob, type: string) => Promise<string | null>>(),
}));
vi.mock('@/components/shell/utils/hostChannel', async (importActual) => ({ ...(await importActual<object>()), ...host }));

import { COMMAND, BackgroundChip, commandMenuNote, Composer, QUESTION_KEYS_HINT, QUESTION_KEYS_PLACEHOLDER } from './Composer';
import { EMPTY_CHAT, reduceChat, type ChatEvent, type ChatState } from './chat-state';
import { dispatchReply, readReply, type ReplyItem } from './reply-draft';
import { formatReply } from './reply-format';
import type { SentFile } from './attachments';
import { readDraft, refuseSentMessage, restoreToBox, showSentMessage, takeRefused, takeRestored, useChatSession, writeDraft } from './chat-store';
import type { ChatFileUpload } from '@/components/shell/utils/hostChannel';

const fold = (events: ChatEvent[]): ChatState => events.reduce((state, event, index) => reduceChat(state, event, index + 1), EMPTY_CHAT);

afterEach(() => { cleanup(); localStorage.clear(); });

describe('the draft the host is told of', () => {
  const composer = (onDraft: (holds: boolean) => void, note: string | null = null) => (
    <Composer sessionId="s-draft" running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} onDraft={onDraft} note={note} />
  );
  it('is there while the box holds text, and gone once it was sent or cleared', () => {
    const told = vi.fn();
    render(composer(told));
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: 'hello' } });
    expect(told).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(told).toHaveBeenLastCalledWith(false);
    fireEvent.change(box, { target: { value: '  ' } });
    expect(told).toHaveBeenLastCalledWith(false);
  });
  it('is told at once when an earlier one is still in the box, and the note shows under it', () => {
    localStorage.setItem('cockpit-chat-draft:s-draft', 'kept');
    const told = vi.fn();
    render(composer(told, 'The agent reads 4 sub-tasks before it answers'));
    expect(told).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('The agent reads 4 sub-tasks before it answers')).toBeTruthy();
    expect(screen.getByLabelText('Message').getAttribute('aria-describedby')).toBe(screen.getByText('The agent reads 4 sub-tasks before it answers').id);
  });
});

it('takes for a command what the host does', () => {
  const host = /export const COMMAND = \/(.+)\/\n/.exec(readFileSync('../host/src/domain/session-runtime.ts', 'utf8'))![1];
  expect(COMMAND.source).toBe(host);
});

it('what goes along shows only beside a message it goes with: not for an empty box, not for a command', () => {
  const note = 'The agent reads 4 sub-tasks before it answers';
  render(<Composer sessionId="s-along" running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} note={note} />);
  const box = screen.getByLabelText('Message');
  for (const [value, shows] of [['', false], ['send it', true], ['/compact', false], ['/home/x is ready', true]] as const) {
    fireEvent.change(box, { target: { value } });
    expect([value, screen.queryByText(note) !== null, box.hasAttribute('aria-describedby')]).toEqual([value, shows, shows]);
  }
});

describe('BackgroundChip', () => {
  it('shows nothing while nothing runs in the background', () => {
    const { container } = render(<BackgroundChip chat={EMPTY_CHAT} onStop={() => {}} />);
    expect(container.textContent).toBe('');
  });

  it('lists a workflow run with its phase and agents, and stops it by its task', () => {
    const stopped: string[] = [];
    const chat = fold([
      { kind: 'workflow_task', taskId: 'w1', toolId: 't1', name: 'review-changes', status: 'running' },
      { kind: 'workflow_task', taskId: 'w1', running: 3, done: 4, phase: 'Review' },
      { kind: 'agent_task', taskId: 'a1', toolId: 't2', description: 'Look', status: 'running', background: true },
    ]);
    render(<BackgroundChip chat={chat} onStop={(taskId) => stopped.push(taskId)} />);
    fireEvent.click(screen.getByRole('button', { name: /1 workflow · 4 agents/ }));
    expect(screen.getByText('review-changes')).toBeTruthy();
    expect(screen.getByText('Review · 3 running, 4 done')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop review-changes' }));
    expect(stopped).toEqual(['w1']);
  });
});

describe('the / menu of a runtime without commands', () => {
  it('says so under the pane\'s own commands, and when nothing matches', () => {
    expect(commandMenuNote(true, 0)).toBeNull();
    expect(commandMenuNote(false, 1)).toBe('This agent takes no / commands of its own in the chat.');
    expect(commandMenuNote(false, 0)).toMatch(/No such command/);
  });

  it('leaves out the Stop of a subagent where the runtime cannot stop one', () => {
    const chat = fold([
      { kind: 'capabilities', models: [], modes: [], features: [] },
      { kind: 'agent_task', taskId: 'a1', toolId: 't2', description: 'Look', status: 'running', background: true },
    ]);
    render(<BackgroundChip chat={chat} onStop={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /1 agent/ }));
    expect(screen.getByText('Look')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop Look' })).toBeNull();
  });
});

describe('what the empty box says', () => {
  const box = (running: boolean, placeholder?: string) => {
    render(<Composer sessionId="s-draft" running={running} placeholder={placeholder} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} onDraft={() => {}} />);
    return (screen.getByLabelText('Message') as HTMLTextAreaElement).placeholder;
  };
  it('is the words it was given, its own without any, and Queue a message while a turn runs', () => {
    expect(box(false, 'Answer Atlas…')).toBe('Answer Atlas…');
    cleanup();
    expect(box(false)).toMatch(/^Message/);
    cleanup();
    expect(box(true, 'Answer Atlas…')).toBe('Queue a message…');
  });
});

describe('the keys to the questions in the empty box', () => {
  let next = 0;
  const waiting = { messageId: 'm1', questions: [{ n: 1, text: 'Ship the report today?' }, { n: 2, text: 'Delete the old drafts?' }] };
  const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
  const media = (matching: string) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === matching, addEventListener() {}, removeEventListener() {} }));
  const show = ({ running = false }: { running?: boolean } = {}) => {
    const sessionId = `s-keys-${next++}`;
    render(
      <Composer
        sessionId={sessionId} running={running} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}}
        onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
        waiting={waiting} messageOrder={['m1']} onToQuestions={() => true}
      />,
    );
    return sessionId;
  };
  afterEach(() => { vi.unstubAllGlobals(); });

  it('names them, the answer keys too, as the placeholder while a question is open and the reply is empty', () => {
    show();
    expect(QUESTION_KEYS_PLACEHOLDER).toBe('Esc or Ctrl+↑ to answer the questions · Y N C D I');
    expect(box().placeholder).toBe(QUESTION_KEYS_PLACEHOLDER);
  });

  it('says them once: no hint line under the box, and the box described by nothing else', () => {
    show();
    expect(screen.queryByText(QUESTION_KEYS_HINT)).toBeNull();
    expect(screen.queryByText(QUESTION_KEYS_PLACEHOLDER)).toBeNull();
    expect(box().hasAttribute('aria-describedby')).toBe(false);
  });

  it('names them under the box again once the box holds text, which hides the placeholder', () => {
    show();
    fireEvent.change(box(), { target: { value: 'Half a thought' } });
    const hint = screen.getByText(QUESTION_KEYS_HINT);
    expect(box().getAttribute('aria-describedby')).toBe(hint.id);
    fireEvent.change(box(), { target: { value: '' } });
    expect(screen.queryByText(QUESTION_KEYS_HINT)).toBeNull();
    expect(box().hasAttribute('aria-describedby')).toBe(false);
  });

  it('is in the colour of quiet text that still reads (4.5:1)', () => {
    show();
    expect(box().className.split(' ')).toContain('placeholder:text-(--color-v2-faint)');
  });

  it('leaves the placeholder to the reply once it holds items; the tray head names the keys then', () => {
    const sessionId = show();
    act(() => { dispatchReply(sessionId, { type: 'answer', messageId: 'm1', block: 1, quote: 'Ship the report today?', question: 1, kind: 'yes' }); });
    expect(box().placeholder).toBe('Add a note to your reply…');
    expect(within(screen.getByText('1 question open').parentElement!).getByText(QUESTION_KEYS_HINT)).toBeTruthy();
    expect(screen.getAllByText(QUESTION_KEYS_HINT)).toHaveLength(1);
  });

  it('is not the placeholder while a turn runs', () => {
    show({ running: true });
    expect(box().placeholder).toBe('Queue a message…');
  });

  it('is not the placeholder in the compact layout or on a touch screen, which have no keyboard to name', () => {
    media('(max-width: 767px)');
    show();
    expect(box().placeholder).not.toBe(QUESTION_KEYS_PLACEHOLDER);
    cleanup();
    media('(pointer: coarse)');
    show();
    expect(box().placeholder).not.toBe(QUESTION_KEYS_PLACEHOLDER);
  });
});

describe('a collected reply', () => {
  let next = 0;
  /** A session of its own per test: the reply stores live for the whole run. */
  const freshSession = () => `s-reply-${next++}`;
  const waiting = { messageId: 'm1', questions: [{ n: 1, text: 'Ship the report today?' }, { n: 2, text: 'Delete the old drafts?' }] };
  const answerFirst = (sessionId: string) => act(() => {
    dispatchReply(sessionId, { type: 'answer', messageId: 'm1', block: 1, quote: 'Ship the report today?', question: 1, kind: 'yes' });
  });
  const composer = (sessionId: string, props: { onSend?: (text: string, images: string[], files: SentFile[]) => boolean; onDraft?: (holds: boolean) => void; onJump?: (item: ReplyItem) => void; running?: boolean; note?: string } = {}) => (
    <Composer
      sessionId={sessionId} running={props.running ?? false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}}
      onSend={props.onSend ?? (() => true)} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
      onDraft={props.onDraft} waiting={waiting} messageOrder={['m1']} onJump={props.onJump} note={props.note}
    />
  );

  it('shows what goes along with the reply under an empty box, as the box\'s description', () => {
    const sessionId = freshSession();
    const note = 'The agent reads 2 sub-tasks before it answers';
    render(composer(sessionId, { note }));
    const box = screen.getByLabelText('Message');
    expect(screen.queryByText(note)).toBeNull();
    answerFirst(sessionId);
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toBe(note);
  });

  it('shows the tray only while it holds items, and asks for a note to it', () => {
    const sessionId = freshSession();
    render(composer(sessionId));
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    expect(screen.queryByText(/in your reply/)).toBeNull();
    expect(box.placeholder).toMatch(/^Message/);
    answerFirst(sessionId);
    expect(screen.getByText('1 in your reply')).toBeTruthy();
    expect(screen.getByText('1 question open')).toBeTruthy();
    expect(box.placeholder).toBe('Add a note to your reply…');
    fireEvent.click(screen.getByRole('button', { name: 'Remove from your reply' }));
    expect(screen.queryByText(/in your reply/)).toBeNull();
    expect(box.placeholder).toMatch(/^Message/);
    expect(document.activeElement).toBe(box);
  });

  it('asks for a note to the reply also while a turn runs, and offers Send', () => {
    const sessionId = freshSession();
    render(composer(sessionId, { running: true }));
    answerFirst(sessionId);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).placeholder).toBe('Add a note to your reply…');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('jumps to a passage from its row', () => {
    const sessionId = freshSession();
    const onJump = vi.fn();
    render(composer(sessionId, { onJump }));
    answerFirst(sessionId);
    fireEvent.click(screen.getByRole('button', { name: /Ship the report today\?/ }));
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1/q1' }));
  });

  it('sends with an empty box, as one formatted message, then empties the reply', () => {
    const sessionId = freshSession();
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    render(composer(sessionId, { onSend }));
    answerFirst(sessionId);
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      formatReply([{ question: 1, quote: 'Ship the report today?', kind: 'yes', text: '' }], [{ n: 2, text: 'Delete the old drafts?' }], ''),
      [],
      [],
    );
    expect(screen.queryByText(/in your reply/)).toBeNull();
    expect(readReply(sessionId).items).toEqual([]);
  });

  it('sends the items in the conversation\'s order with the note under them on Enter', () => {
    const sessionId = freshSession();
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    render(composer(sessionId, { onSend }));
    act(() => {
      dispatchReply(sessionId, { type: 'answer', messageId: 'm1', block: 2, quote: 'Delete the old drafts?', question: 2, kind: 'no' });
    });
    answerFirst(sessionId);
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: '  Thanks.  ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toBe(formatReply(
      [{ question: 1, quote: 'Ship the report today?', kind: 'yes', text: '' }, { question: 2, quote: 'Delete the old drafts?', kind: 'no', text: '' }],
      [],
      'Thanks.',
    ));
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('keeps the items and the text when the send is refused', () => {
    const sessionId = freshSession();
    render(composer(sessionId, { onSend: () => false }));
    answerFirst(sessionId);
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Thanks.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(box.value).toBe('Thanks.');
    expect(screen.getByText('1 in your reply')).toBeTruthy();
    expect(readReply(sessionId).items).toHaveLength(1);
  });

  it('sends a command as it is and keeps the reply for later', () => {
    const sessionId = freshSession();
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    render(composer(sessionId, { onSend }));
    answerFirst(sessionId);
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: '/compact' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('/compact', [], []);
    expect(readReply(sessionId).items).toHaveLength(1);
  });

  it('tells the host a draft is held while the reply has items, with the box empty', () => {
    const sessionId = freshSession();
    const told = vi.fn();
    render(composer(sessionId, { onDraft: told }));
    expect(told).toHaveBeenLastCalledWith(false);
    answerFirst(sessionId);
    expect(told).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(told).toHaveBeenLastCalledWith(false);
  });
});

describe('attaching files', () => {
  const aborts: string[] = [];
  /** An upload as the host channel gives it: its outcome, and a way to call it off. */
  const uploading = (done: Promise<ChatFileUpload | null>) => ({ done, abort: () => { aborts.push('aborted'); } });
  const MB = 1024 * 1024;
  const sized = (name: string, type: string, size: number) => {
    const file = new File(['x'], name, { type });
    Object.defineProperty(file, 'size', { value: size });
    return file;
  };
  const xlsx = () => sized('Budget 2026.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2.4 * MB);
  const render_ = (onSend: (text: string, images: string[], files: SentFile[]) => boolean = () => true) => {
    const { container } = render(
      <Composer sessionId="s-files" running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={onSend} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} />,
    );
    return container.querySelector('input[type=file]') as HTMLInputElement;
  };
  const pick = async (picker: HTMLInputElement, ...files: File[]) => {
    await act(async () => { fireEvent.change(picker, { target: { files } }); });
  };
  const uploaded = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Budget 2026.xlsx', size: 2.4 * MB };

  // Unmounted first: a box that goes away calls off its uploads, which must not count for the next test.
  afterEach(() => { cleanup(); host.uploadChatFile.mockReset(); host.uploadPastedImage.mockReset(); aborts.length = 0; });

  it('takes any type: the picker names none', () => {
    expect(render_().hasAttribute('accept')).toBe(false);
    expect(screen.getByRole('button', { name: 'Attach a file' })).toBeTruthy();
  });

  it('shows a spreadsheet as a chip with its name and size, and uploads it to the session', async () => {
    host.uploadChatFile.mockReturnValue(uploading(Promise.resolve({ ok: true, file: uploaded })));
    await pick(render_(), xlsx());
    expect(host.uploadChatFile).toHaveBeenCalledWith('s-files', expect.objectContaining({ name: 'Budget 2026.xlsx' }), expect.any(Function));
    expect(screen.getByText('Budget 2026.xlsx')).toBeTruthy();
    expect(screen.getByText('2.4 MB')).toBeTruthy();
  });

  it('cannot send while a file uploads, and sends its upload id once it is there', async () => {
    let done: (value: { ok: true; file: typeof uploaded }) => void = () => {};
    host.uploadChatFile.mockReturnValue(uploading(new Promise((resolve) => { done = resolve; })));
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    await pick(render_(onSend), xlsx());
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(screen.getByRole('progressbar', { name: 'Uploading Budget 2026.xlsx' })).toBeTruthy();
    await act(async () => { done({ ok: true, file: uploaded }); });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledWith('', [], [uploaded]);
    expect(screen.queryByText('Budget 2026.xlsx')).toBeNull();
  });

  it('drops a file its remove button takes away', async () => {
    host.uploadChatFile.mockReturnValue(uploading(Promise.resolve({ ok: true, file: uploaded })));
    await pick(render_(), xlsx());
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    expect(screen.queryByText('Budget 2026.xlsx')).toBeNull();
  });

  it('says why a file could not be uploaded, in the host\'s words, and drops it', async () => {
    host.uploadChatFile.mockReturnValue(uploading(Promise.resolve({ ok: false, problem: 'Session not found' })));
    await pick(render_(), xlsx());
    expect(screen.getByRole('alert').textContent).toBe('Session not found');
    expect(screen.queryByText('Budget 2026.xlsx')).toBeNull();
  });

  it('refuses a file over 50 MB before uploading it', async () => {
    await pick(render_(), sized('video.mp4', 'video/mp4', 51 * MB));
    expect(screen.getByRole('alert').textContent).toBe('A file can be at most 50 MB.');
    expect(host.uploadChatFile).not.toHaveBeenCalled();
  });

  it('attaches a pasted file that is no image', async () => {
    host.uploadChatFile.mockReturnValue(uploading(Promise.resolve({ ok: true, file: { id: uploaded.id, name: 'notes.pdf', size: 2048 } })));
    render_();
    const pdf = sized('notes.pdf', 'application/pdf', 2048);
    await act(async () => { fireEvent.paste(screen.getByLabelText('Message'), { clipboardData: { files: [pdf], getData: () => '' } }); });
    expect(host.uploadChatFile).toHaveBeenCalledWith('s-files', pdf, expect.any(Function));
    expect(screen.getByText('notes.pdf')).toBeTruthy();
  });

  it('still shows an image as a thumbnail and sends it as an image', async () => {
    const createObjectURL = vi.fn(() => 'blob:preview');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    host.uploadPastedImage.mockResolvedValue('/home/u/.eml-cockpit/paste-images/11111111-1111-1111-1111-111111111111.png');
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    await pick(render_(onSend), sized('shot.png', 'image/png', 1 * MB));
    expect((screen.getByAltText('To send') as HTMLImageElement).src).toBe('blob:preview');
    expect(host.uploadChatFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith('', ['11111111-1111-1111-1111-111111111111.png'], []);
    vi.unstubAllGlobals();
  });

  it('drops what was attached when the box changes to another session: the files belong to the one before', async () => {
    host.uploadChatFile.mockReturnValue(uploading(Promise.resolve({ ok: true, file: uploaded })));
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    const box = (sessionId: string) => (
      <Composer sessionId={sessionId} running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={onSend} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} />
    );
    const { container, rerender } = render(box('s-before'));
    await pick(container.querySelector('input[type=file]') as HTMLInputElement, xlsx());
    expect(screen.getByText('Budget 2026.xlsx')).toBeTruthy();
    rerender(box('s-after'));
    expect(screen.queryByText('Budget 2026.xlsx')).toBeNull();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith('hi', [], []);
  });

  it('forgets an upload of the session before that ends after the switch', async () => {
    let fail: (value: { ok: false; problem: string }) => void = () => {};
    host.uploadChatFile.mockReturnValue(uploading(new Promise((resolve) => { fail = resolve; })));
    const box = (sessionId: string) => (
      <Composer sessionId={sessionId} running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} />
    );
    const { container, rerender } = render(box('s-before'));
    await pick(container.querySelector('input[type=file]') as HTMLInputElement, xlsx());
    rerender(box('s-after'));
    await act(async () => { fail({ ok: false, problem: 'Session not found' }); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('forgets an upload from before a switch away and back to the same session', async () => {
    let failFile: (value: { ok: false; problem: string }) => void = () => {};
    let failImage: (value: null) => void = () => {};
    host.uploadChatFile.mockReturnValue(uploading(new Promise((resolve) => { failFile = resolve; })));
    host.uploadPastedImage.mockReturnValue(new Promise((resolve) => { failImage = resolve; }));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }));
    const box = (sessionId: string) => (
      <Composer sessionId={sessionId} running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} />
    );
    const { container, rerender } = render(box('s-a'));
    await pick(container.querySelector('input[type=file]') as HTMLInputElement, xlsx(), sized('shot.png', 'image/png', 1024));
    rerender(box('s-b'));
    rerender(box('s-a'));
    await act(async () => { failFile({ ok: false, problem: 'Session not found' }); failImage(null); });
    expect(screen.queryByRole('alert')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('says nothing of a failed upload whose file was taken out of the box meanwhile', async () => {
    let failFile: (value: { ok: false; problem: string }) => void = () => {};
    let failImage: (value: null) => void = () => {};
    host.uploadChatFile.mockReturnValue(uploading(new Promise((resolve) => { failFile = resolve; })));
    host.uploadPastedImage.mockReturnValue(new Promise((resolve) => { failImage = resolve; }));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }));
    await pick(render_(), xlsx(), sized('shot.png', 'image/png', 1024));
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    await act(async () => { failFile({ ok: false, problem: 'Session not found' }); failImage(null); });
    expect(screen.queryByRole('alert')).toBeNull();
    vi.unstubAllGlobals();
  });


  it('shows how far a file has gone up, for the eye and for a screen reader', async () => {
    let progress: (fraction: number) => void = () => {};
    host.uploadChatFile.mockImplementation((_sessionId, _file, onProgress) => {
      progress = onProgress ?? progress;
      return uploading(new Promise(() => {}));
    });
    await pick(render_(), xlsx());
    const bar = screen.getByRole('progressbar', { name: 'Uploading Budget 2026.xlsx' });
    expect([bar.getAttribute('aria-valuemin'), bar.getAttribute('aria-valuemax'), bar.getAttribute('aria-valuenow')]).toEqual(['0', '100', '0']);
    act(() => { progress(0.374); });
    expect(bar.getAttribute('aria-valuenow')).toBe('37');
    expect(bar.textContent).toBe('37%');
  });

  it('calls an upload off when its chip is removed, or the box changes session', async () => {
    host.uploadChatFile.mockImplementation(() => uploading(new Promise(() => {})));
    const box = (sessionId: string) => (
      <Composer sessionId={sessionId} running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} />
    );
    const { container, rerender } = render(box('s-off'));
    await pick(container.querySelector('input[type=file]') as HTMLInputElement, xlsx());
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    expect(aborts).toEqual(['aborted']);
    await pick(container.querySelector('input[type=file]') as HTMLInputElement, xlsx());
    rerender(box('s-other'));
    expect(aborts).toEqual(['aborted', 'aborted']);
  });

  it('does not call off an upload that is done', async () => {
    host.uploadChatFile.mockReturnValue(uploading(Promise.resolve({ ok: true, file: uploaded })));
    await pick(render_(), xlsx());
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    expect(aborts).toEqual([]);
  });

  it('calls off every upload under way when the box goes away', async () => {
    host.uploadChatFile.mockImplementation(() => uploading(new Promise(() => {})));
    const { container, unmount } = render(
      <Composer sessionId="s-gone" running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} />,
    );
    await pick(container.querySelector('input[type=file]') as HTMLInputElement, xlsx(), sized('b.pdf', 'application/pdf', 2048));
    unmount();
    expect(aborts).toEqual(['aborted', 'aborted']);
  });
});

describe('a message the host refused', () => {
  /** The box as the chat pane gives it its session's refusals. */
  function Box({ sessionId }: { sessionId: string }) {
    const { refused } = useChatSession(sessionId);
    return <Composer sessionId={sessionId} running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} refused={refused} />;
  }
  const refuse = (sessionId: string, id: string, text: string) => act(() => { showSentMessage(sessionId, id, text); refuseSentMessage(sessionId, id); });
  const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;

  it('comes back into an empty box once, several joined by a blank line, and not again after a remount', () => {
    const { unmount } = render(<Box sessionId="r-once" />);
    // Several come together: the messages that waited when the view left the session.
    act(() => {
      showSentMessage('r-once', 'm1', 'first');
      showSentMessage('r-once', 'm2', 'second');
      refuseSentMessage('r-once', 'm1');
      refuseSentMessage('r-once', 'm2');
    });
    expect(box().value).toBe('first\n\nsecond');
    expect(takeRefused('r-once')).toEqual([]);
    fireEvent.change(box(), { target: { value: '' } });
    unmount();
    render(<Box sessionId="r-once" />);
    expect(box().value).toBe('');
  });

  it('leaves a box that holds words, and is dropped then, not kept for later', () => {
    writeDraft('r-full', 'mine');
    render(<Box sessionId="r-full" />);
    refuse('r-full', 'm1', 'older');
    expect(box().value).toBe('mine');
    expect(takeRefused('r-full')).toEqual([]);
  });

  it('goes into the box of its own session when the box switches to it, and leaves the other session\'s words', () => {
    writeDraft('r-a', 'words of a');
    refuse('r-b', 'm1', 'for b');
    const { rerender } = render(<Box sessionId="r-a" />);
    expect(box().value).toBe('words of a');
    rerender(<Box sessionId="r-b" />);
    expect(box().value).toBe('for b');
    expect(readDraft('r-a')).toBe('words of a');
  });

  it('leaves the words a session kept when the box switches to it from an empty one', () => {
    writeDraft('r-d', 'kept in d');
    refuse('r-d', 'm1', 'refused in d');
    const { rerender } = render(<Box sessionId="r-c" />);
    expect(box().value).toBe('');
    rerender(<Box sessionId="r-d" />);
    expect(box().value).toBe('kept in d');
  });
});

describe('a message a rewind gave back', () => {
  const report = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Q1.xlsx', size: 5120 };
  /** The box as the chat pane gives it what a rewind put back. */
  function Box({ sessionId, onSend = () => true, rewinding = false }: { sessionId: string; onSend?: (text: string, images: string[], files: SentFile[]) => boolean; rewinding?: boolean }) {
    const { restored } = useChatSession(sessionId);
    return <Composer sessionId={sessionId} running={false} status={null} chat={EMPTY_CHAT} session={null} onUse={() => {}} onSend={onSend} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true} restored={restored} rewinding={rewinding} />;
  }
  const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;

  it('goes into the box before the draft it holds, which stays, with its files attached again', () => {
    writeDraft('w-draft', 'my draft');
    const onSend = vi.fn((_text: string, _images: string[], _files: SentFile[]) => true);
    render(<Box sessionId="w-draft" onSend={onSend} />);
    act(() => { restoreToBox('w-draft', { text: 'Check December too', files: [report], images: 0 }); });
    expect(box().value).toBe('Check December too\n\nmy draft');
    expect(screen.getByTitle('Q1.xlsx')).toBeTruthy();
    expect(takeRestored('w-draft')).toBeNull();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('Check December too\n\nmy draft', [], [report]);
  });

  it('asks for its images again, since only how many there were came back', () => {
    render(<Box sessionId="w-images" />);
    act(() => { restoreToBox('w-images', { text: 'See these', files: [], images: 2 }); });
    expect(box().value).toBe('See these');
    expect(screen.getByText('The message had 2 images. Paste them again.')).toBeTruthy();
  });

  it('sends nothing while a rewind runs', () => {
    writeDraft('w-busy', 'not yet');
    const onSend = vi.fn(() => true);
    render(<Box sessionId="w-busy" onSend={onSend} rewinding />);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
  });
});

describe('Esc in an empty box', () => {
  const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
  const props = { running: false, status: null, chat: EMPTY_CHAT, session: null, onUse: () => {}, onSend: () => true, onStop: () => {}, onSetMode: () => true, onStopAgent: () => {}, onSetModel: () => true };

  it('leaves the box where the chat lets it, and keeps the key from the layers around it', () => {
    const onLeave = vi.fn();
    render(<Composer sessionId="e-leave" {...props} onLeave={onLeave} />);
    const pressed = fireEvent.keyDown(box(), { key: 'Escape' });
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(pressed).toBe(false);
  });

  it('leaves a box that holds a draft alone, and does as before where the chat does not let it leave', () => {
    const onLeave = vi.fn();
    writeDraft('e-draft', 'mine');
    render(<Composer sessionId="e-draft" {...props} onLeave={onLeave} />);
    expect(fireEvent.keyDown(box(), { key: 'Escape' })).toBe(true);
    expect(onLeave).not.toHaveBeenCalled();
    cleanup();
    render(<Composer sessionId="e-plain" {...props} />);
    expect(fireEvent.keyDown(box(), { key: 'Escape' })).toBe(true);
  });
});
