/**
 * Private note storage.
 *
 * One JSON file per workspace, under data/notes. The workspace key comes from
 * the signed-in account, never from the request body, so a note cannot be read
 * from another account. Notes are study material, not personal memories, and
 * they never enter the memory engine.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { NOTE_LIMITS, type Note } from '../shared/notes';
import { id, nowIso } from '../shared/utils';

export class NoteStoreError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = 'NoteStoreError';
  }
}

function assertWorkspace(workspace: string): string {
  if (!/^[a-z0-9_-]{1,64}$/i.test(workspace)) throw new NoteStoreError('Invalid workspace.', 400);
  return workspace;
}

function assertNoteId(noteId: string): string {
  if (!/^note_[a-z0-9]{4,32}$/i.test(noteId)) throw new NoteStoreError('Invalid note id.', 400);
  return noteId;
}

function cleanTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (title.length < 1) throw new NoteStoreError('A note needs a title.');
  if (title.length > NOTE_LIMITS.maxTitle) throw new NoteStoreError(`A title can have at most ${NOTE_LIMITS.maxTitle} characters.`);
  return title;
}

function cleanContent(value: unknown): string {
  const content = typeof value === 'string' ? value.trim() : '';
  if (content.length < 1) throw new NoteStoreError('A note needs some text.');
  if (content.length > NOTE_LIMITS.maxContent) throw new NoteStoreError('This note is too long.');
  return content;
}

function cleanSubject(value: unknown): string {
  const subject = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return subject.slice(0, NOTE_LIMITS.maxSubject);
}

export class NoteService {
  private readonly root: string;
  private readonly cache = new Map<string, Note[]>();

  constructor(directory: string) {
    this.root = resolve(directory);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  private pathFor(workspace: string): string {
    return join(this.root, `${assertWorkspace(workspace)}.json`);
  }

  list(workspace: string): Note[] {
    const key = assertWorkspace(workspace);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const path = this.pathFor(key);
    let notes: Note[] = [];
    if (existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as { notes?: Note[] };
        if (Array.isArray(parsed.notes)) {
          notes = parsed.notes.filter((note) => note && typeof note.id === 'string');
        }
      } catch {
        console.error('[mnemo] skipped an unreadable note file');
      }
    }
    this.cache.set(key, notes);
    return notes;
  }

  private save(workspace: string, notes: Note[]): void {
    const path = this.pathFor(workspace);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, notes }, null, 2), 'utf8');
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Some mounts do not support chmod.
    }
    renameSync(tmp, path);
    this.cache.set(workspace, notes);
  }

  create(workspace: string, input: Record<string, unknown>): Note {
    const notes = this.list(workspace);
    if (notes.length >= NOTE_LIMITS.maxNotes) {
      throw new NoteStoreError(`This workspace already has ${NOTE_LIMITS.maxNotes} notes. Delete one first.`, 409);
    }
    const at = nowIso();
    const note: Note = {
      id: id('note'),
      title: cleanTitle(input.title),
      content: cleanContent(input.content),
      subject: cleanSubject(input.subject),
      origin: input.origin === 'chat' ? 'chat' : 'manual',
      createdAt: at,
      updatedAt: at,
    };
    this.save(workspace, [note, ...notes]);
    return note;
  }

  update(workspace: string, noteId: string, patch: Record<string, unknown>): Note {
    const notes = this.list(workspace);
    const index = notes.findIndex((note) => note.id === assertNoteId(noteId));
    if (index < 0) throw new NoteStoreError('Note not found in this workspace.', 404);
    const current = notes[index];
    const next: Note = {
      ...current,
      title: patch.title === undefined ? current.title : cleanTitle(patch.title),
      content: patch.content === undefined ? current.content : cleanContent(patch.content),
      subject: patch.subject === undefined ? current.subject : cleanSubject(patch.subject),
      updatedAt: nowIso(),
    };
    const copy = [...notes];
    copy[index] = next;
    this.save(workspace, copy);
    return next;
  }

  delete(workspace: string, noteId: string): Note {
    const notes = this.list(workspace);
    const index = notes.findIndex((note) => note.id === assertNoteId(noteId));
    if (index < 0) throw new NoteStoreError('Note not found in this workspace.', 404);
    const [removed] = notes.splice(index, 1);
    this.save(workspace, notes);
    return removed;
  }

  deleteAll(workspace: string): number {
    const key = assertWorkspace(workspace);
    const count = this.list(key).length;
    this.cache.delete(key);
    const path = this.pathFor(key);
    if (existsSync(path)) {
      try {
        rmSync(path, { force: true });
      } catch {
        // The cache is already empty, so the notes are gone from this process.
      }
    }
    return count;
  }
}
