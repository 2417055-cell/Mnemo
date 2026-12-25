import type { DocumentSummary } from '../shared/documents';

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function docExtent(doc: DocumentSummary): string {
  if (doc.pageCount) return `${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}`;
  if (doc.slideCount) return `${doc.slideCount} slide${doc.slideCount === 1 ? '' : 's'}`;
  return `${doc.sectionCount} section${doc.sectionCount === 1 ? '' : 's'}`;
}

export function savedStudyAction(id: string): void {
  try {
    localStorage.setItem('mnemo.study.action', id);
  } catch {
    // Storage can be blocked; the Study Space still opens.
  }
}

export function savedStudyDocument(id: string): void {
  try {
    localStorage.setItem('mnemo.study.doc', id);
  } catch {
    // ignore
  }
}

export function openSavedConversation(id: string): void {
  try {
    localStorage.setItem('mnemo.chat.last', id);
  } catch {
    // ignore
  }
}
