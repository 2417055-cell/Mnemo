/**
 * Private document storage.
 *
 * Every file is written under a workspace directory that comes from the
 * signed-in account, never from the request body. The file name on disk is a
 * generated id, so a client-supplied name cannot escape the directory.
 *
 * The API never serves these files. A document can only be reached through a
 * route that first resolves the caller's workspace.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  canReadDocuments,
  citationName,
  DOCUMENT_LIMITS,
  retrieveDocumentChunks,
  safeDocumentName,
  type DocumentKind,
  type DocumentSearchResult,
  type DocumentSummary,
  type ParsedDocument,
  type StoredDocument,
} from '../shared/documents';
import type { MnemoEngine } from '../shared/engine';
import { id, nowIso } from '../shared/utils';

interface DocumentFile {
  version: 1;
  summary: DocumentSummary;
  sections: StoredDocument['sections'];
}

const KIND_MIME: Record<DocumentKind, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export class DocumentStoreError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = 'DocumentStoreError';
  }
}

function assertWorkspace(workspace: string): string {
  if (!/^[a-z0-9_-]{1,64}$/i.test(workspace)) {
    throw new DocumentStoreError('Invalid workspace.', 400);
  }
  return workspace;
}

function assertDocId(docId: string): string {
  if (!/^doc_[a-z0-9]{4,32}$/i.test(docId)) throw new DocumentStoreError('Invalid document id.', 400);
  return docId;
}

export class DocumentService {
  private readonly root: string;
  private readonly cache = new Map<string, Map<string, StoredDocument>>();

  constructor(directory: string) {
    this.root = resolve(directory);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  private dirFor(workspace: string): string {
    return join(this.root, assertWorkspace(workspace));
  }

  private pathFor(workspace: string, docId: string): string {
    return join(this.dirFor(workspace), `${assertDocId(docId)}.json`);
  }

  private loaded(workspace: string): Map<string, StoredDocument> {
    const key = assertWorkspace(workspace);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const map = new Map<string, StoredDocument>();
    const dir = this.dirFor(key);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(dir, entry), 'utf8')) as DocumentFile;
        if (parsed?.summary?.id && Array.isArray(parsed.sections)) {
          map.set(parsed.summary.id, { ...parsed.summary, sections: parsed.sections });
        }
      } catch {
        // A damaged file is skipped, never served.
        console.error('[mnemo] skipped an unreadable document record');
      }
    }
    this.cache.set(key, map);
    return map;
  }

  list(workspace: string): DocumentSummary[] {
    return [...this.loaded(workspace).values()]
      .map(({ sections: _sections, ...summary }) => summary)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  get(workspace: string, docId: string): StoredDocument | null {
    return this.loaded(workspace).get(assertDocId(docId)) ?? null;
  }

  count(workspace: string): number {
    return this.loaded(workspace).size;
  }

  add(workspace: string, rawName: string, parsed: ParsedDocument, size = 0): DocumentSummary {
    const key = assertWorkspace(workspace);
    const existing = this.loaded(key);
    if (existing.size >= DOCUMENT_LIMITS.maxPerWorkspace) {
      throw new DocumentStoreError(
        `This workspace already has ${DOCUMENT_LIMITS.maxPerWorkspace} documents. Remove one before you upload another.`,
        409,
      );
    }
    const name = safeDocumentName(rawName, parsed.kind);
    if (existing.size > 0) {
      const duplicate = [...existing.values()].find(
        (doc) => doc.name.toLowerCase() === name.toLowerCase() && doc.wordCount === parsed.wordCount,
      );
      if (duplicate) {
        throw new DocumentStoreError(`"${name}" is already uploaded in this workspace.`, 409);
      }
    }

    const docId = id('doc');
    const summary: DocumentSummary = {
      id: docId,
      name,
      citeName: citationName(name),
      kind: parsed.kind,
      mime: KIND_MIME[parsed.kind],
      size,
      uploadedAt: nowIso(),
      title: parsed.title,
      author: parsed.author,
      pageCount: parsed.pageCount,
      slideCount: parsed.slideCount,
      sectionCount: parsed.sections.length,
      wordCount: parsed.wordCount,
      warnings: parsed.warnings,
    };
    const record: StoredDocument = { ...summary, sections: parsed.sections };
    this.write(key, record);
    existing.set(docId, record);
    return summary;
  }

  private write(workspace: string, doc: StoredDocument): void {
    const dir = this.dirFor(workspace);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = this.pathFor(workspace, doc.id);
    const payload: DocumentFile = {
      version: 1,
      summary: {
        id: doc.id,
        name: doc.name,
        citeName: doc.citeName,
        kind: doc.kind,
        mime: doc.mime,
        size: doc.size,
        uploadedAt: doc.uploadedAt,
        title: doc.title,
        author: doc.author,
        pageCount: doc.pageCount,
        slideCount: doc.slideCount,
        sectionCount: doc.sectionCount,
        wordCount: doc.wordCount,
        warnings: doc.warnings,
      },
      sections: doc.sections,
    };
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Some mounts do not support chmod.
    }
    renameSync(tmp, path);
  }

  delete(workspace: string, docId: string): DocumentSummary | null {
    const key = assertWorkspace(workspace);
    const doc = this.loaded(key).get(assertDocId(docId));
    if (!doc) return null;
    const path = this.pathFor(key, docId);
    if (existsSync(path)) unlinkSync(path);
    this.loaded(key).delete(docId);
    const { sections: _sections, ...summary } = doc;
    return summary;
  }

  deleteAll(workspace: string): number {
    const key = assertWorkspace(workspace);
    const docs = this.loaded(key);
    const count = docs.size;
    for (const docId of [...docs.keys()]) this.delete(key, docId);
    if (existsSync(this.dirFor(key))) {
      try {
        rmSync(this.dirFor(key), { recursive: true, force: true });
      } catch {
        // The records are already gone; an empty directory is harmless.
      }
    }
    this.cache.delete(key);
    return count;
  }

  /**
   * Find the document sections that may answer this question.
   * The permission check happens before any text is read into the result.
   */
  search(workspace: string, question: string, agentId: string, limit = 6, documentIds?: string[]): DocumentSearchResult {
    const docs = [...this.loaded(workspace).values()];
    if (docs.length === 0) {
      return { chunks: [], available: 0, documentIntent: false, blockedReason: null };
    }
    if (!canReadDocuments(agentId)) {
      return {
        chunks: [],
        available: docs.length,
        documentIntent: false,
        blockedReason: `${agentId} is not allowed to read study documents. Owner, Study Agent and Research Agent can read them.`,
      };
    }
    return retrieveDocumentChunks(docs, question, { limit, documentIds });
  }

  /**
   * A document can contain text that an earlier answer quoted. Removing the
   * document therefore removes those answers instead of leaving a copy behind.
   */
  scrubConversations(engine: MnemoEngine, docId: string, documentName: string): number {
    let removed = 0;
    for (const conversation of engine.state.conversations) {
      for (const message of conversation.messages) {
        if (!message.sources?.some((source) => source.docId === docId)) continue;
        message.sources = message.sources.filter((source) => source.docId !== docId);
        if (message.role === 'agent') {
          message.text =
            '[Answer removed: its source document was deleted. The document text is gone from this workspace.]';
          message.trace = [];
          removed += 1;
        }
      }
    }
    engine.recordDecision({
      actorId: 'owner',
      type: 'forget',
      memoryId: null,
      summary: `Deleted document "${documentName}" and removed ${removed} answer(s) that used it.`,
    });
    engine.store.notify();
    engine.store.rebuildDerivedLayers();
    return removed;
  }

  stats(workspace: string): { documents: number; sections: number; words: number } {
    const docs = [...this.loaded(workspace).values()];
    return {
      documents: docs.length,
      sections: docs.reduce((sum, doc) => sum + doc.sectionCount, 0),
      words: docs.reduce((sum, doc) => sum + doc.wordCount, 0),
    };
  }
}

export { KIND_MIME };
