/**
 * Document intelligence, shared by the server, the agent and the UI.
 *
 * Uploaded study material is kept separate from personal memory:
 *   - a document is parsed into sections that keep a page or slide number;
 *   - sections are chunked so a question sends only the relevant excerpts;
 *   - retrieval ranks chunks inside one workspace only;
 *   - citations are checked against the chunks that were actually retrieved.
 *
 * Nothing here writes to the memory engine. Document text never becomes a
 * personal memory, and a personal memory is never presented as document text.
 */

import type { ChatSource } from './types';
import { tokenize } from './utils';

export type DocumentKind = 'pdf' | 'pptx' | 'ppt' | 'docx';

export const DOCUMENT_KINDS: DocumentKind[] = ['pdf', 'pptx', 'ppt', 'docx'];

export const DOCUMENT_EXTENSIONS: Record<DocumentKind, string[]> = {
  pdf: ['pdf'],
  pptx: ['pptx'],
  ppt: ['ppt'],
  docx: ['docx'],
};

export const DOCUMENT_LIMITS = {
  /** One upload. */
  maxBytes: 15 * 1024 * 1024,
  /** Documents per workspace. */
  maxPerWorkspace: 20,
  /** Uncompressed ZIP payload, so a small zip bomb cannot exhaust memory. */
  maxUncompressedBytes: 60 * 1024 * 1024,
  maxZipEntries: 4000,
  maxPages: 400,
  maxSlides: 300,
  maxExtractedChars: 2_000_000,
  /** Context sent to the model for one answer. */
  maxContextChars: 9000,
  chunkChars: 1200,
  chunkOverlapChars: 150,
  maxChunksPerAnswer: 6,
  maxChunksPerDocument: 3,
} as const;

/** Agents that may read this workspace's documents. Everyone else is denied. */
export const DOCUMENT_READERS = ['owner', 'agent.study', 'agent.research'];
export const DOCUMENT_WRITERS = ['owner'];

export function canReadDocuments(agentId: string): boolean {
  return DOCUMENT_READERS.includes(agentId);
}

export function canWriteDocuments(agentId: string): boolean {
  return DOCUMENT_WRITERS.includes(agentId);
}

export interface DocumentSection {
  index: number;
  heading: string | null;
  /** PDF page number, from the file. Null when the format has no pages. */
  page: number | null;
  /** Presentation slide number, from the file. Null when there are no slides. */
  slide: number | null;
  text: string;
}

export interface ParsedDocument {
  kind: DocumentKind;
  title: string | null;
  author: string | null;
  pageCount: number | null;
  slideCount: number | null;
  sections: DocumentSection[];
  wordCount: number;
  warnings: string[];
}

export interface DocumentSummary {
  id: string;
  name: string;
  /** Name used inside citations: no commas or brackets. */
  citeName: string;
  kind: DocumentKind;
  mime: string;
  size: number;
  uploadedAt: string;
  title: string | null;
  author: string | null;
  pageCount: number | null;
  slideCount: number | null;
  sectionCount: number;
  wordCount: number;
  warnings: string[];
}

export interface StoredDocument extends DocumentSummary {
  sections: DocumentSection[];
}

export interface DocumentChunk {
  docId: string;
  documentName: string;
  citeName: string;
  kind: DocumentKind;
  chunkIndex: number;
  sectionIndex: number;
  heading: string | null;
  page: number | null;
  slide: number | null;
  text: string;
  score: number;
  matchedTokens: string[];
}

export interface DocumentSearchResult {
  chunks: DocumentChunk[];
  /** Documents in this workspace. */
  available: number;
  /** True when the question names a document, page, chapter or study task. */
  documentIntent: boolean;
  /** Set when the acting agent may not read documents. */
  blockedReason: string | null;
}

/** Strip anything that would break an inline citation or a filename. */
export function citationName(name: string): string {
  const cleaned = name
    .replace(/[,[\]<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'document';
}

/** Safe display name: no path, no control characters. */
export function safeDocumentName(raw: string, kind: DocumentKind): string {
  const base = raw.split(/[\\/]/).pop() ?? raw;
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  const name = cleaned || `upload.${kind}`;
  return name.toLowerCase().endsWith(`.${kind}`) ? name : `${name}.${kind}`;
}

export function extensionOf(name: string): string {
  const match = /\.([a-z0-9]{1,6})$/i.exec(name.trim());
  return match ? match[1].toLowerCase() : '';
}

/** Split sections into overlapping chunks that keep their page or slide. */
export function chunkSections(
  sections: DocumentSection[],
  maxChars: number = DOCUMENT_LIMITS.chunkChars,
  overlap: number = DOCUMENT_LIMITS.chunkOverlapChars,
): Omit<DocumentChunk, 'docId' | 'documentName' | 'citeName' | 'kind' | 'chunkIndex' | 'score' | 'matchedTokens'>[] {
  const out: Omit<DocumentChunk, 'docId' | 'documentName' | 'citeName' | 'kind' | 'chunkIndex' | 'score' | 'matchedTokens'>[] = [];
  for (const section of sections) {
    const text = section.text.replace(/\r/g, '').trim();
    if (text.length < 20) continue;
    if (text.length <= maxChars) {
      out.push({
        sectionIndex: section.index,
        heading: section.heading,
        page: section.page,
        slide: section.slide,
        text,
      });
      continue;
    }
    let start = 0;
    while (start < text.length) {
      let end = Math.min(text.length, start + maxChars);
      if (end < text.length) {
        // Prefer a sentence or word boundary.
        const slice = text.slice(start, end);
        const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('\n'));
        if (boundary > maxChars * 0.5) end = start + boundary + 1;
        else {
          const space = slice.lastIndexOf(' ');
          if (space > maxChars * 0.5) end = start + space;
        }
      }
      const piece = text.slice(start, end).trim();
      if (piece.length >= 20) {
        out.push({
          sectionIndex: section.index,
          heading: section.heading,
          page: section.page,
          slide: section.slide,
          text: piece,
        });
      }
      if (end >= text.length) break;
      start = Math.max(end - overlap, start + 1);
    }
  }
  return out;
}

/** A stable key for a page or slide reference. */
export function referenceKey(chunk: Pick<DocumentChunk, 'citeName' | 'page' | 'slide'>): string {
  const unit = chunk.page !== null ? `p${chunk.page}` : chunk.slide !== null ? `s${chunk.slide}` : 'none';
  return `${chunk.citeName.toLowerCase()}|${unit}`;
}

export function sourceFor(chunk: DocumentChunk): ChatSource {
  return {
    docId: chunk.docId,
    documentName: chunk.documentName,
    page: chunk.page,
    slide: chunk.slide,
    heading: chunk.heading,
  };
}

export function sourceLabel(source: ChatSource): string {
  if (source.page !== null) return `${source.documentName} — page ${source.page}`;
  if (source.slide !== null) return `${source.documentName} — slide ${source.slide}`;
  return source.documentName;
}

/** Questions that clearly ask about uploaded material. */
export function wantsDocumentContext(question: string): boolean {
  return (
    /\b(document|documents|pdf|pdfs|ppt|pptx|slide|slides|page|pages|chapter|chapters|notes|uploaded|attachment|material|textbook|syllabus|summar\w*|mcqs?|multiple[-\s]?choice|viva|revision)\b/i.test(
      question,
    ) || isStudyTask(question)
  );
}

/** A whole-document task, where leading sections are the right context. */
export function isWholeDocumentRequest(question: string): boolean {
  return /\b(summar\w*|overview|key points|main points|whole document|entire document|revision notes|important (?:exam|examination) questions)\b/i.test(
    question,
  );
}

/** A study task that should use the document when one is present. */
export function isStudyTask(question: string): boolean {
  return /\b(explain|compare|define|terminolog\w*|generate|create|make|write|viva|mcq|question|notes|revision|topic|concept|chapter)\b/i.test(
    question,
  );
}

interface IndexedChunk {
  chunk: DocumentChunk;
  tokens: Set<string>;
}

function indexDocuments(documents: StoredDocument[]): IndexedChunk[] {
  const out: IndexedChunk[] = [];
  for (const doc of documents) {
    const pieces = chunkSections(doc.sections);
    pieces.forEach((piece, index) => {
      const chunk: DocumentChunk = {
        ...piece,
        docId: doc.id,
        documentName: doc.name,
        citeName: doc.citeName,
        kind: doc.kind,
        chunkIndex: index,
        score: 0,
        matchedTokens: [],
      };
      const tokens = new Set(
        tokenize(`${doc.name} ${doc.title ?? ''} ${piece.heading ?? ''} ${piece.text}`),
      );
      out.push({ chunk, tokens });
    });
  }
  return out;
}

/**
 * Rank document chunks for one question.
 *
 * A question with no document cue and no shared word gets no context, so a
 * personal-memory question is not answered from unrelated study material.
 */
export function retrieveDocumentChunks(
  documents: StoredDocument[],
  question: string,
  options: { limit?: number; maxChars?: number; documentIds?: string[] } = {},
): DocumentSearchResult {
  // A student can pick the documents in scope in the chat. The scope is a
  // filter on this workspace's documents, never a way to reach another one.
  const scoping = Boolean(options.documentIds && options.documentIds.length > 0);
  const scoped = scoping
    ? documents.filter((doc) => options.documentIds?.includes(doc.id))
    : documents;
  const intent = wantsDocumentContext(question) || scoping;
  const available = scoped.length;
  if (available === 0) return { chunks: [], available, documentIntent: intent, blockedReason: null };

  const indexed = indexDocuments(scoped);
  if (indexed.length === 0) return { chunks: [], available, documentIntent: intent, blockedReason: null };

  const queryTokens = [...new Set(tokenize(question))].filter((t) => t.length >= 2);

  // If the question names a document, search that document only. This keeps
  // "summarise biology.pdf" from pulling in every other upload.
  const lowerQuestion = question.toLowerCase();
  const questionParts = lowerQuestion
    .split(/[^a-z0-9._-]+/)
    .map((part) => part.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
  const namedDocs = new Set<string>();
  // A full file name is the clearest signal: "summarise biology.pdf" must not
  // also pull in biology.docx. The name must be a whole token, so
  // "large-biology.docx" does not also match "biology.docx".
  for (const doc of documents) {
    if (questionParts.includes(doc.name.toLowerCase())) namedDocs.add(doc.id);
  }
  if (namedDocs.size === 0) {
    for (const doc of documents) {
      const base = doc.name.replace(/\.[a-z0-9]+$/i, '').toLowerCase();
      if (base.length < 3) continue;
      const boundary = new RegExp(`(^|[^a-z0-9-])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
      if (boundary.test(lowerQuestion)) namedDocs.add(doc.id);
    }
  }
  const pool = namedDocs.size > 0 ? indexed.filter((entry) => namedDocs.has(entry.chunk.docId)) : indexed;

  const df = new Map<string, number>();
  for (const entry of pool) {
    for (const token of queryTokens) if (entry.tokens.has(token)) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const idf = (token: string): number => Math.log(1 + pool.length / (1 + (df.get(token) ?? 0)));
  const queryWeight = queryTokens.reduce((sum, token) => sum + idf(token), 0) || 1;

  for (const entry of pool) {
    const matched = queryTokens.filter((token) => entry.tokens.has(token));
    const lexical = matched.reduce((sum, token) => sum + idf(token), 0) / queryWeight;
    const headingTokens = new Set(tokenize(entry.chunk.heading ?? ''));
    const headingHits = queryTokens.filter((token) => headingTokens.has(token)).length;
    const headingBonus = headingHits > 0 ? Math.min(0.2, headingHits * 0.1) : 0;
    entry.chunk.matchedTokens = matched;
    entry.chunk.score = Math.round((lexical + headingBonus) * 1000) / 1000;
  }

  const limit = Math.max(1, Math.min(options.limit ?? DOCUMENT_LIMITS.maxChunksPerAnswer, 12));
  const maxChars = Math.max(1000, options.maxChars ?? DOCUMENT_LIMITS.maxContextChars);

  const ranked = pool
    .filter((entry) => entry.chunk.matchedTokens.length > 0)
    .sort((a, b) => b.chunk.score - a.chunk.score);

  const strong = ranked.filter(
    (entry) =>
      entry.chunk.score >= 0.22 ||
      entry.chunk.matchedTokens.some((token) => token.length >= 6) ||
      entry.chunk.matchedTokens.length >= 2,
  );

  // A study task often says "this document" and names no content words. When
  // nothing matches, the leading sections of an explicitly scoped document are
  // the right context, so the student is not told the file lacks an answer.
  const useLeadingSections =
    (intent && isWholeDocumentRequest(question)) ||
    (intent && isStudyTask(question) && strong.length === 0) ||
    (scoping && strong.length === 0);

  let selected: IndexedChunk[];
  if (useLeadingSections) {
    // Put the first chunk of every document first, then a few more in order.
    const ordered = [...pool].sort((a, b) => {
      if (a.chunk.chunkIndex !== b.chunk.chunkIndex) return a.chunk.chunkIndex - b.chunk.chunkIndex;
      return a.chunk.documentName.localeCompare(b.chunk.documentName);
    });
    selected = ordered.slice(0, Math.max(limit, Math.min(4, ordered.length)));
  } else {
    selected = strong.length > 0 ? strong.slice(0, Math.max(limit * 2, limit)) : [];
  }

  // Keep the context inside the character budget and spread it across documents.
  const perDocument = new Map<string, number>();
  const chosen: DocumentChunk[] = [];
  let chars = 0;
  for (const entry of selected) {
    const count = perDocument.get(entry.chunk.docId) ?? 0;
    if (count >= DOCUMENT_LIMITS.maxChunksPerDocument) continue;
    if (chars + entry.chunk.text.length > maxChars && chosen.length > 0) continue;
    chosen.push(entry.chunk);
    perDocument.set(entry.chunk.docId, count + 1);
    chars += entry.chunk.text.length;
    if (chosen.length >= limit) break;
  }

  return { chunks: chosen, available, documentIntent: intent, blockedReason: null };
}

/** Prompt-ready excerpts with an explicit heading for each page or slide. */
export function formatDocumentContext(chunks: DocumentChunk[]): string {
  return chunks
    .map((chunk) => {
      const where =
        chunk.page !== null
          ? `page ${chunk.page}`
          : chunk.slide !== null
            ? `slide ${chunk.slide}`
            : `text block ${chunk.chunkIndex + 1}`;
      const heading = chunk.heading ? `, section "${chunk.heading}"` : '';
      const cite =
        chunk.page !== null || chunk.slide !== null
          ? `[Doc: ${chunk.citeName}, ${chunk.page !== null ? `p. ${chunk.page}` : `slide ${chunk.slide}`}]`
          : `[Doc: ${chunk.citeName}]`;
      return `### ${chunk.documentName} — ${where}${heading}\nCitation form: ${cite}\n${chunk.text}`;
    })
    .join('\n\n');
}

const CITATION = /\[Doc:\s*([^,\]]+?),\s*(p\.|page|slides?)\s*(\d+)(?:\s*[-–]\s*(\d+))?\]/gi;

export interface CitationCheck {
  text: string;
  cited: { citeName: string; page: number | null; slide: number | null }[];
  rejected: string[];
}

/**
 * Keep only citations that map to a retrieved page or slide.
 * A made-up page number is removed instead of shown to the student.
 */
export function verifyCitations(text: string, chunks: DocumentChunk[]): CitationCheck {
  const byName = new Map<string, Map<string, DocumentChunk>>();
  for (const chunk of chunks) {
    const key = chunk.citeName.toLowerCase();
    const map = byName.get(key) ?? new Map<string, DocumentChunk>();
    map.set(referenceKey(chunk), chunk);
    byName.set(key, map);
  }

  const cited: CitationCheck['cited'] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();

  const rewritten = text.replace(CITATION, (full, rawName: string, unit: string, startText: string, endText?: string) => {
    const name = rawName.trim();
    const start = Number(startText);
    const end = endText ? Number(endText) : start;
    const docs = byName.get(name.toLowerCase());
    if (!docs || !Number.isFinite(start) || !Number.isFinite(end)) {
      rejected.push(full);
      return '[unverified reference removed]';
    }
    const isSlide = unit.toLowerCase().startsWith('slide');
    const pages: number[] = [];
    for (let page = Math.min(start, end); page <= Math.max(start, end) && pages.length < 30; page += 1) {
      pages.push(page);
    }
    const matches = pages.every((page) =>
      [...docs.values()].some((chunk) =>
        isSlide ? chunk.slide === page : chunk.page === page,
      ),
    );
    if (!matches) {
      rejected.push(full);
      return '[unverified reference removed]';
    }
    const key = `${name.toLowerCase()}|${isSlide ? 's' : 'p'}|${start}|${end}`;
    if (!seen.has(key)) {
      seen.add(key);
      const found = [...docs.values()].find((chunk) =>
        isSlide ? chunk.slide === start : chunk.page === start,
      );
      cited.push({
        citeName: found?.citeName ?? name,
        page: isSlide ? null : start,
        slide: isSlide ? start : null,
      });
    }
    return full;
  });

  return { text: rewritten, cited, rejected };
}

/** The source list shown under an answer. Only retrieved sections appear. */
export function sourcesFromChunks(chunks: DocumentChunk[]): ChatSource[] {
  const seen = new Set<string>();
  const out: ChatSource[] = [];
  for (const chunk of chunks) {
    const key = referenceKey(chunk);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sourceFor(chunk));
  }
  return out;
}

/**
 * Deterministic document answer, used when the model is off or unreachable.
 * It quotes the extracted text and never explains beyond it.
 */
export function composeDocumentExcerpts(question: string, chunks: DocumentChunk[]): string {
  if (chunks.length === 0) {
    return 'No section of your uploaded documents matched that question.';
  }
  const lines = chunks.map((chunk) => {
    const where =
      chunk.page !== null
        ? `page ${chunk.page}`
        : chunk.slide !== null
          ? `slide ${chunk.slide}`
          : `text block ${chunk.chunkIndex + 1}`;
    const quote = chunk.text.length > 420 ? `${chunk.text.slice(0, 417)}…` : chunk.text;
    return `• ${chunk.documentName}, ${where}${chunk.heading ? ` (${chunk.heading})` : ''}\n  ${quote}`;
  });
  return [
    `From your uploaded documents, these sections relate to “${question}”:`,
    lines.join('\n\n'),
    'This is extracted document text, not a model explanation. No key was used, and nothing was invented.',
  ].join('\n\n');
}
