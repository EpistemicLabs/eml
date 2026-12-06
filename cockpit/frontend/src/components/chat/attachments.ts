// What a file attached to a chat message is sent as. An image the model takes goes inside the message, as before;
// any other file, and an image too large or of a type the model does not take, is uploaded to the session's folder
// on the host and goes by its path (host domain/chat-attachments.ts). The host refuses the same limits.

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// What the model takes per image; the host refuses more as well.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

export type AttachmentKind = { kind: 'image' } | { kind: 'file' } | { kind: 'refused'; problem: string };

/** A file uploaded for a message: its upload id, and what its chip shows. */
export interface SentFile {
  id: string;
  name: string;
  size: number;
}

export function attachmentKind(file: { type: string; size: number }): AttachmentKind {
  if (file.size === 0) return { kind: 'refused', problem: 'An empty file cannot be attached.' };
  if (file.size > MAX_FILE_BYTES) return { kind: 'refused', problem: 'A file can be at most 50 MB.' };
  return IMAGE_TYPES.includes(file.type) && file.size <= MAX_IMAGE_BYTES ? { kind: 'image' } : { kind: 'file' };
}
