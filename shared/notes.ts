/** Notebook types shared by the API and the UI. Notes are not memories. */

export interface Note {
  id: string;
  title: string;
  content: string;
  subject: string;
  /** Where the note came from: written by hand or saved from an AI answer. */
  origin: 'manual' | 'chat';
  createdAt: string;
  updatedAt: string;
}

export const NOTE_LIMITS = {
  maxNotes: 500,
  maxTitle: 120,
  maxContent: 20_000,
  maxSubject: 60,
} as const;
