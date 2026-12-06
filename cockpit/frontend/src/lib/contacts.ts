// A new contact of the Inbox (host contacts-api.ts): a WhatsApp chat no open task holds. The page reads its messages
// and creates a task from it, adds it to one or ignores it. Message text is from outside: shown as plain text only.

export interface ContactFile {
  id: string;
  mimeType: string;
  bytes: number;
}

export interface ContactMessage {
  id: string;
  /** `you`: the account's own message, sent from the phone or by an agent. */
  from: 'contact' | 'you';
  text: string;
  receivedAt: string;
  files: ContactFile[];
}

export interface Contact {
  ref: string;
  /** The number (E.164); null when WhatsApp did not show it. */
  address: string | null;
  /** The name the sender gave themselves: theirs, not checked. */
  name: string;
  earlierTaskId: string | null;
  /** Someone took it on or ignored it meanwhile. */
  handled: boolean;
  messages: ContactMessage[];
}

/** `off`: the bridge does not answer now; `gone`: no such contact here any more. */
export type ContactRead = { kind: 'contact'; contact: Contact } | { kind: 'off' } | { kind: 'gone' };

export type ContactAction = { ok: true; sessionId?: string } | { ok: false; message: string };

const base = (ref: string) => `/api/v1/contacts/${encodeURIComponent(ref)}`;
const space = (spaceId: string) => `spaceId=${encodeURIComponent(spaceId)}`;

export async function readContact(ref: string, spaceId: string): Promise<ContactRead> {
  const res = await fetch(`${base(ref)}?${space(spaceId)}`);
  if (res.status === 503) return { kind: 'off' };
  if (!res.ok) return { kind: 'gone' };
  return { kind: 'contact', contact: (await res.json()) as Contact };
}

/** Where an image of the chat is fetched from. */
export const contactImageUrl = (ref: string, spaceId: string, fileId: string): string => `${base(ref)}/files/${encodeURIComponent(fileId)}?${space(spaceId)}`;

async function act(ref: string, action: 'start' | 'add' | 'ignore', body: Record<string, string | string[]>): Promise<ContactAction> {
  try {
    const res = await fetch(`${base(ref)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const answer = (await res.json().catch(() => ({}))) as { sessionId?: string; error?: { message?: string } };
    if (res.ok) return { ok: true, ...(answer.sessionId ? { sessionId: answer.sessionId } : {}) };
    return { ok: false, message: answer.error?.message ?? `The cockpit answered ${res.status}.` };
  } catch {
    return { ok: false, message: 'The cockpit cannot be reached; try again in a moment.' };
  }
}

/** A session of the space's agent for the contact, in the project; it agrees the task with you, then links the chat. */
export const startContact = (ref: string, spaceId: string, projectId: string) => act(ref, 'start', { spaceId, projectId });
/** The chat goes to an open task of the space, which wakes for its messages. */
export const addContact = (ref: string, spaceId: string, taskId: string) => act(ref, 'add', { spaceId, taskId });
/** The messages shown go out of the Inbox; one that came after brings the contact back. */
export const ignoreContact = (ref: string, spaceId: string, messageIds: string[]) => act(ref, 'ignore', { spaceId, messageIds });

const LAST_PROJECT = 'cockpit-contact-project';

/** The project a contact's task was last created in, in that space: the picker starts there. */
export function lastProject(spaceId: string): string | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_PROJECT) ?? '{}') as Record<string, unknown>;
    const value = raw[spaceId];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

export function rememberProject(spaceId: string, projectId: string): void {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_PROJECT) ?? '{}') as Record<string, unknown>;
    localStorage.setItem(LAST_PROJECT, JSON.stringify({ ...raw, [spaceId]: projectId }));
  } catch { /* per-viewer only */ }
}
