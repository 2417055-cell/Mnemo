/**
 * Server-side document parsing.
 *
 * The file type is decided from the bytes, not from the client's name or MIME
 * type. Each parser keeps the structure a student needs for a citation:
 * PDF pages, presentation slides, headings and metadata.
 *
 * No parser runs file content, follows links, or writes to disk. The caller
 * gets a plain data structure and decides what to store.
 */

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import mammoth from 'mammoth';
import JSZip from 'jszip';

import {
  DOCUMENT_LIMITS,
  extensionOf,
  type DocumentSection,
  type ParsedDocument,
} from '../shared/documents';

export class DocumentParseError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = 'DocumentParseError';
  }
}

const PDF_MAGIC = '%PDF-';
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function startsWith(buffer: Buffer, magic: Buffer, offset = 0): boolean {
  return buffer.length >= offset + magic.length && buffer.subarray(offset, offset + magic.length).equals(magic);
}

export function detectFileKind(buffer: Buffer): 'pdf' | 'zip' | 'ole' | 'unknown' {
  if (startsWith(buffer, Buffer.from(PDF_MAGIC))) return 'pdf';
  if (startsWith(buffer, ZIP_MAGIC)) return 'zip';
  if (startsWith(buffer, OLE_MAGIC)) return 'ole';
  return 'unknown';
}

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(sections: DocumentSection[]): number {
  return sections.reduce((sum, section) => sum + section.text.split(/\s+/).filter(Boolean).length, 0);
}

/** Split a long text block into paragraph-sized sections. */
function sectionPieces(
  text: string,
  meta: { page: number | null; slide: number | null; heading: string | null },
  startIndex: number,
): DocumentSection[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const pieces: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (current.length > 0 && current.length + paragraph.length > 3600) {
      pieces.push(current);
      current = '';
    }
    current = current.length > 0 ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current.trim().length > 0) pieces.push(current);
  return pieces.map((piece, offset) => ({
    index: startIndex + offset,
    heading: meta.heading,
    page: meta.page,
    slide: meta.slide,
    text: piece,
  }));
}

// ------------------------------------------------------------------------ PDF

const BODY_SIZE_FALLBACK = 11;

interface PdfLine {
  text: string;
  y: number;
  x: number;
  height: number;
  bold: boolean;
}

function groupPdfLines(
  items: { str: string; transform: number[]; height?: number; fontName?: string }[],
): PdfLine[] {
  const lines: PdfLine[] = [];
  for (const item of items) {
    const text = (item.str ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const y = Math.round(item.transform?.[5] ?? 0);
    const x = Math.round(item.transform?.[4] ?? 0);
    const height = Math.round((item.height ?? item.transform?.[3] ?? 0) * 10) / 10;
    const fontName = (item.fontName ?? '').toLowerCase();
    const line = lines.find((candidate) => Math.abs(candidate.y - y) <= 2);
    if (line) {
      const gap = x - (line.x + line.text.length * 0.5);
      line.text = `${line.text}${gap > 1 ? ' ' : ''}${text}`;
    } else {
      lines.push({ text, y, x, height, bold: fontName.includes('bold') });
    }
  }
  lines.sort((a, b) => b.y - a.y || a.x - b.x);
  return lines;
}

function median(values: number[]): number {
  if (values.length === 0) return BODY_SIZE_FALLBACK;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? BODY_SIZE_FALLBACK;
}

async function parsePdf(buffer: Buffer, name: string): Promise<ParsedDocument> {
  const task = getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let pdf: Awaited<typeof task.promise>;
  try {
    pdf = await task.promise;
  } catch (error) {
    const message = (error as Error).message ?? '';
    const errorName = (error as { name?: string }).name ?? '';
    if (errorName === 'PasswordException' || /password/i.test(message)) {
      throw new DocumentParseError(
        'This PDF is password-protected. Remove the password and upload it again.',
        422,
      );
    }
    throw new DocumentParseError(
      'This PDF could not be read. The file may be corrupted. Try to open it in a PDF reader first.',
      422,
    );
  }

  try {
    if (pdf.numPages > DOCUMENT_LIMITS.maxPages) {
      throw new DocumentParseError(
        `This PDF has ${pdf.numPages} pages. The limit is ${DOCUMENT_LIMITS.maxPages} pages. Split the file and upload one part.`,
        413,
      );
    }

    let title: string | null = null;
    let author: string | null = null;
    try {
      const meta = await pdf.getMetadata();
      const info = (meta?.info ?? {}) as { Title?: unknown; Author?: unknown };
      if (typeof info.Title === 'string' && info.Title.trim()) title = info.Title.trim().slice(0, 300);
      if (typeof info.Author === 'string' && info.Author.trim()) author = info.Author.trim().slice(0, 300);
    } catch {
      // Metadata is optional.
    }

    const sections: DocumentSection[] = [];
    let extracted = 0;
    const warnings: string[] = [];
    let emptyPages = 0;

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const items = content.items
        .filter((item): item is typeof item & { str: string; transform: number[] } =>
          'str' in item && Array.isArray((item as { transform?: number[] }).transform),
        )
        .map((item) => ({
          str: item.str,
          transform: item.transform,
          height: (item as { height?: number }).height,
          fontName: (item as { fontName?: string }).fontName,
        }));
      const lines = groupPdfLines(items);
      if (lines.length === 0) {
        emptyPages += 1;
        continue;
      }

      const bodySize = median(lines.map((line) => line.height || BODY_SIZE_FALLBACK));
      let current = '';
      let heading: string | null = null;
      let previous: PdfLine | null = null;

      const flush = (): void => {
        const text = current.trim();
        if (text.length >= 3 && extracted < DOCUMENT_LIMITS.maxExtractedChars) {
          sections.push(...sectionPieces(text, { page: pageNumber, slide: null, heading }, sections.length));
          extracted += text.length;
        }
        current = '';
      };

      for (const line of lines) {
        const size = line.height || bodySize;
        const isHeading =
          line.text.length <= 140 &&
          (size >= bodySize * 1.22 || (line.bold && line.text.length <= 90 && size >= bodySize));
        if (isHeading) {
          flush();
          heading = line.text.slice(0, 200);
          current = line.text;
        } else {
          if (previous) {
            const gap = previous.y - line.y;
            const paragraphBreak = gap > Math.max(bodySize * 1.7, 14);
            if (/[-\u2010\u2011]$/.test(current)) current = current.slice(0, -1);
            else current += paragraphBreak ? '\n\n' : ' ';
          }
          current += line.text;
        }
        previous = line;
      }
      flush();
      if (extracted >= DOCUMENT_LIMITS.maxExtractedChars) {
        warnings.push(
          `Only the first ${DOCUMENT_LIMITS.maxExtractedChars.toLocaleString('en-US')} characters were kept.`,
        );
        break;
      }
    }

    if (sections.length === 0) {
      throw new DocumentParseError(
        'No text could be extracted from this PDF. It may be a scanned image. OCR is not supported yet.',
        422,
      );
    }
    if (emptyPages > 0) warnings.push(`${emptyPages} page(s) had no extractable text.`);
    if (pdf.numPages > 40) {
      warnings.push(`This PDF has ${pdf.numPages} pages. Answers use only the sections that match your question.`);
    }

    return {
      kind: 'pdf',
      title: title ?? sections.find((section) => section.heading)?.heading ?? name.replace(/\.pdf$/i, ''),
      author,
      pageCount: pdf.numPages,
      slideCount: null,
      sections: sections.map((section, index) => ({ ...section, index })),
      wordCount: wordCount(sections),
      warnings,
    };
  } finally {
    await pdf.destroy().catch(() => undefined);
  }
}

// ----------------------------------------------------------------------- DOCX

async function openZip(buffer: Buffer): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
  } catch {
    throw new DocumentParseError(
      'This file could not be opened. It is not a valid PowerPoint or Word file, or it is corrupted.',
      422,
    );
  }
  const entries = Object.values(zip.files);
  if (entries.length > DOCUMENT_LIMITS.maxZipEntries) {
    throw new DocumentParseError('This file contains too many internal parts.', 422);
  }
  let uncompressed = 0;
  for (const entry of entries) {
    const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
    if (typeof size === 'number') uncompressed += size;
  }
  if (uncompressed > DOCUMENT_LIMITS.maxUncompressedBytes) {
    throw new DocumentParseError('This file is too large when opened. The uncompressed limit is 60 MB.', 413);
  }
  return zip;
}

async function readZipText(zip: JSZip, path: string): Promise<string> {
  const file = zip.file(path);
  if (!file) return '';
  return file.async('string');
}

function coreMetadata(xml: string): { title: string | null; author: string | null } {
  if (!xml) return { title: null, author: null };
  const title = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(xml)?.[1];
  const creator = /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(xml)?.[1];
  return {
    title: title ? decodeXml(title).slice(0, 300) || null : null,
    author: creator ? decodeXml(creator).slice(0, 300) || null : null,
  };
}

function htmlBlocks(html: string): { tag: string; text: string }[] {
  const blocks: { tag: string; text: string }[] = [];
  const pattern = /<(h[1-6]|p|li)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const text = decodeXml(match[2].replace(/<br\s*\/?>/gi, ' '));
    if (text) blocks.push({ tag: match[1].toLowerCase(), text });
  }
  return blocks;
}

async function parseDocx(buffer: Buffer, zip: JSZip, name: string): Promise<ParsedDocument> {
  const documentXml = zip.file('word/document.xml');
  if (!documentXml) {
    throw new DocumentParseError('This ZIP file is not a Word document: it has no word/document.xml.', 422);
  }
  for (const required of ['word/document.xml']) {
    if (!zip.file(required)) throw new DocumentParseError('This Word file is incomplete or corrupted.', 422);
  }

  let html = '';
  const warnings: string[] = [];
  try {
    const result = await mammoth.convertToHtml({ buffer });
    html = result.value;
    for (const message of result.messages) {
      if (message.type === 'warning' && warnings.length < 5) warnings.push(message.message);
    }
  } catch {
    throw new DocumentParseError(
      'This Word file could not be read. The file may be corrupted. Try to open it in Word first.',
      422,
    );
  }

  const blocks = htmlBlocks(html);
  const sections: DocumentSection[] = [];
  let heading: string | null = null;
  let current = '';
  let extracted = 0;

  const flush = (): void => {
    const text = current.trim();
    if (text.length >= 3 && extracted < DOCUMENT_LIMITS.maxExtractedChars) {
      sections.push(...sectionPieces(text, { page: null, slide: null, heading }, sections.length));
      extracted += text.length;
    }
    current = '';
  };

  for (const block of blocks) {
    if (/^h[1-6]$/.test(block.tag)) {
      flush();
      heading = block.text.slice(0, 200);
      current = block.text;
    } else {
      current = current.length > 0 ? `${current}\n\n${block.text}` : block.text;
    }
  }
  flush();

  if (sections.length === 0) {
    throw new DocumentParseError('No text could be extracted from this Word document.', 422);
  }
  const core = coreMetadata(await readZipText(zip, 'docProps/core.xml'));
  warnings.push('Word files do not store page numbers, so references name the section instead of a page.');
  return {
    kind: 'docx',
    title: core.title ?? heading ?? name.replace(/\.docx$/i, ''),
    author: core.author,
    pageCount: null,
    slideCount: null,
    sections: sections.map((section, index) => ({ ...section, index })),
    wordCount: wordCount(sections),
    warnings,
  };
}

// ----------------------------------------------------------------------- PPTX

function slideNumber(path: string): number {
  return Number(/slide(\d+)\.xml$/i.exec(path)?.[1] ?? 0);
}

function shapeTexts(xml: string): { title: string | null; paragraphs: string[]; hasNotes: boolean } {
  let title: string | null = null;
  const paragraphs: string[] = [];
  const shapePattern = /<p:sp>([\s\S]*?)<\/p:sp>/gi;
  let shape: RegExpExecArray | null;
  while ((shape = shapePattern.exec(xml)) !== null) {
    const body = shape[1];
    const placeholder = /<p:ph\b[^>]*\btype="([^"]+)"/i.exec(body)?.[1]?.toLowerCase() ?? '';
    if (placeholder === 'sldnum' || placeholder === 'ftr' || placeholder === 'dt') continue;
    const isTitle = placeholder === 'title' || placeholder === 'ctrtitle';
    const paragraphPattern = /<a:p>([\s\S]*?)<\/a:p>/gi;
    let paragraph: RegExpExecArray | null;
    while ((paragraph = paragraphPattern.exec(body)) !== null) {
      const runs = [...paragraph[1].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)].map((m) => decodeXml(m[1]));
      const text = runs.join(' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (isTitle && !title) title = text.slice(0, 200);
      paragraphs.push(text);
    }
  }
  return { title, paragraphs, hasNotes: /<p:notes/i.test(xml) };
}

/**
 * Slide order comes from presentation.xml, not from file names. PowerPoint can
 * reorder slides without renaming slide1.xml, so a citation must use the real
 * position in the deck.
 */
async function orderedSlidePaths(zip: JSZip): Promise<string[]> {
  const all = Object.keys(zip.files)
    .filter((path) => /^ppt\/slides\/slide\d+\.xml$/i.test(path))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
  const presentation = await readZipText(zip, 'ppt/presentation.xml');
  const rels = await readZipText(zip, 'ppt/_rels/presentation.xml.rels');
  if (!presentation || !rels) return all;

  const targets = new Map<string, string>();
  for (const match of rels.matchAll(/<Relationship\b[^>]*>/gi)) {
    const tag = match[0];
    const id = /\bId="([^"]+)"/i.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(tag)?.[1];
    if (!id || !target) continue;
    const cleaned = target.replace(/^\.\//, '').replace(/^\//, '');
    targets.set(id, cleaned.startsWith('ppt/') ? cleaned : `ppt/${cleaned}`);
  }

  const ordered: string[] = [];
  for (const match of presentation.matchAll(/<p:sldId\b[^>]*>/gi)) {
    const relId = /\br:id="([^"]+)"/i.exec(match[0])?.[1];
    if (!relId) continue;
    const path = targets.get(relId);
    if (path && all.includes(path) && !ordered.includes(path)) ordered.push(path);
  }
  for (const path of all) if (!ordered.includes(path)) ordered.push(path);
  return ordered;
}

async function parsePptx(zip: JSZip, name: string): Promise<ParsedDocument> {
  if (!zip.file('ppt/presentation.xml')) {
    throw new DocumentParseError('This ZIP file is not a PowerPoint presentation: it has no ppt/presentation.xml.', 422);
  }
  const slidePaths = await orderedSlidePaths(zip);
  if (slidePaths.length === 0) throw new DocumentParseError('This presentation has no slides.', 422);
  if (slidePaths.length > DOCUMENT_LIMITS.maxSlides) {
    throw new DocumentParseError(
      `This presentation has ${slidePaths.length} slides. The limit is ${DOCUMENT_LIMITS.maxSlides}.`,
      413,
    );
  }

  const sections: DocumentSection[] = [];
  const warnings: string[] = [];
  let extracted = 0;

  for (let position = 0; position < slidePaths.length; position += 1) {
    const path = slidePaths[position];
    const slide = position + 1;
    const xml = await readZipText(zip, path);
    const { title, paragraphs } = shapeTexts(xml);
    const text = paragraphs.join('\n');
    if (text.trim().length === 0) {
      warnings.push(`Slide ${slide} has no extractable text (it may contain only an image).`);
      continue;
    }
    if (extracted >= DOCUMENT_LIMITS.maxExtractedChars) {
      warnings.push('Only the first slides were kept because the file is very large.');
      break;
    }
    for (const piece of sectionPieces(
      text,
      { page: null, slide, heading: title },
      sections.length,
    )) {
      sections.push(piece);
      extracted += piece.text.length;
    }
  }

  if (sections.length === 0) {
    throw new DocumentParseError('No text could be extracted from this presentation.', 422);
  }
  const core = coreMetadata(await readZipText(zip, 'docProps/core.xml'));
  if (slidePaths.length > 40) warnings.push('This presentation has many slides. Answers use only matching slides.');
  return {
    kind: 'pptx',
    title: core.title ?? sections.find((section) => section.heading)?.heading ?? name.replace(/\.pptx$/i, ''),
    author: core.author,
    pageCount: null,
    slideCount: slidePaths.length,
    sections: sections.map((section, index) => ({ ...section, index })),
    wordCount: wordCount(sections),
    warnings,
  };
}

// ------------------------------------------------------------------------ PPT

/**
 * Legacy PowerPoint (binary .ppt) has no public, simple text index. Mnemo reads
 * the text atoms that PowerPoint writes into the file. This recovers the text,
 * but it cannot recover reliable slide boundaries, so it never cites a slide
 * number it did not read.
 */
function parseLegacyPpt(buffer: Buffer, name: string): ParsedDocument {
  const texts: string[] = [];
  const seen = new Set<string>();
  let extracted = 0;

  for (let offset = 0; offset + 8 <= buffer.length; offset += 1) {
    const type = buffer.readUInt16LE(offset + 2);
    if (type !== 0x0fa0 && type !== 0x0fa8) continue;
    const length = buffer.readUInt32LE(offset + 4);
    if (length === 0 || length > 200_000 || offset + 8 + length > buffer.length) continue;
    const payload = buffer.subarray(offset + 8, offset + 8 + length);
    let text = '';
    if (type === 0x0fa0) {
      text = payload.toString('utf16le');
    } else {
      text = payload.toString('latin1');
    }
    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length < 2) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    texts.push(text);
    extracted += text.length;
    if (extracted >= DOCUMENT_LIMITS.maxExtractedChars) break;
    offset += 7 + length;
  }

  if (texts.length === 0) {
    throw new DocumentParseError(
      'No text could be extracted from this .ppt file. Save it as .pptx and upload it again.',
      422,
    );
  }

  const sections: DocumentSection[] = [];
  let current = '';
  for (const text of texts) {
    if (current.length > 0 && current.length + text.length > 2400) {
      sections.push(...sectionPieces(current, { page: null, slide: null, heading: null }, sections.length));
      current = '';
    }
    current = current.length > 0 ? `${current}\n${text}` : text;
  }
  if (current) sections.push(...sectionPieces(current, { page: null, slide: null, heading: null }, sections.length));

  return {
    kind: 'ppt',
    title: texts[0]?.slice(0, 200) ?? name.replace(/\.ppt$/i, ''),
    author: null,
    pageCount: null,
    slideCount: null,
    sections: sections.map((section, index) => ({ ...section, index })),
    wordCount: wordCount(sections),
    warnings: [
      'Legacy .ppt files do not keep reliable slide boundaries. Text is extracted, but no slide number is cited. Save as .pptx for slide references.',
    ],
  };
}

// --------------------------------------------------------------------- entry

/**
 * Validate the bytes and parse a document.
 * Throws DocumentParseError with a message a student can act on.
 */
export async function parseUploadedDocument(
  buffer: Buffer,
  rawName: string,
  declaredMime = '',
): Promise<ParsedDocument> {
  if (buffer.length === 0) throw new DocumentParseError('The file is empty.');
  if (buffer.length > DOCUMENT_LIMITS.maxBytes) {
    throw new DocumentParseError(
      `The file is ${(buffer.length / 1024 / 1024).toFixed(1)} MB. The limit is 15 MB.`,
      413,
    );
  }
  if (declaredMime && /^image\//i.test(declaredMime)) {
    throw new DocumentParseError('Images are not supported. Upload a PDF, PPT, PPTX or DOCX file.');
  }

  const extension = extensionOf(rawName);
  if (!['pdf', 'ppt', 'pptx', 'docx'].includes(extension)) {
    throw new DocumentParseError('Unsupported file type. Upload a PDF, PPT, PPTX or DOCX file.');
  }

  const kind = detectFileKind(buffer);
  if (kind === 'unknown') {
    throw new DocumentParseError(
      'This file is not a valid PDF, PPT, PPTX or DOCX file. Its content does not match its name.',
      422,
    );
  }
  if (kind === 'pdf' && extension !== 'pdf') {
    throw new DocumentParseError(`This file is a PDF, but its name ends with .${extension}. Rename it to .pdf.`);
  }
  if (kind === 'ole' && extension !== 'ppt') {
    throw new DocumentParseError(
      'This is an old binary Office file. Only .ppt presentations are supported, not .doc. Save the file as DOCX, PPTX or PDF.',
    );
  }
  if (kind === 'pdf') return parsePdf(buffer, rawName);
  if (kind === 'ole') {
    const hasPowerPointStream =
      buffer.includes(Buffer.from('PowerPoint Document', 'latin1')) ||
      buffer.includes(Buffer.from('PowerPoint Document', 'utf16le'));
    if (!hasPowerPointStream) {
      throw new DocumentParseError('This binary file is not a PowerPoint presentation.', 422);
    }
    return parseLegacyPpt(buffer, rawName);
  }

  const zip = await openZip(buffer);
  if (zip.file('word/document.xml')) {
    if (extension !== 'docx') throw new DocumentParseError('This is a Word document. Rename it to .docx.');
    return parseDocx(buffer, zip, rawName);
  }
  if (zip.file('ppt/presentation.xml') || zip.file('ppt/slides/slide1.xml')) {
    if (extension !== 'pptx') throw new DocumentParseError('This is a PowerPoint presentation. Rename it to .pptx.');
    return parsePptx(zip, rawName);
  }
  throw new DocumentParseError('This ZIP file is not a Word or PowerPoint document.', 422);
}
