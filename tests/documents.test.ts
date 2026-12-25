import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  chunkSections,
  citationName,
  formatDocumentContext,
  retrieveDocumentChunks,
  sourcesFromChunks,
  verifyCitations,
  type ParsedDocument,
  type StoredDocument,
} from '../shared/documents';
import { handleTurn } from '../shared/agent';
import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { composeAnswerWithLlm, readLlmConfig } from '../shared/llm';
import { DocumentService } from '../server/document-store';
import { DocumentParseError, parseUploadedDocument } from '../server/document-parse';

const fixture = (name: string): Buffer => readFileSync(resolve('tests/fixtures', name));

const tempDirs: string[] = [];

function tempService(): { service: DocumentService; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mnemo-docs-'));
  tempDirs.push(dir);
  return { service: new DocumentService(dir), dir };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

function stored(parsed: ParsedDocument, id = 'doc_abc12345', name = 'notes.pdf'): StoredDocument {
  return {
    id,
    name,
    citeName: citationName(name),
    kind: parsed.kind,
    mime: 'application/pdf',
    size: 100,
    uploadedAt: '2026-01-01T00:00:00.000Z',
    title: parsed.title,
    author: parsed.author,
    pageCount: parsed.pageCount,
    slideCount: parsed.slideCount,
    sectionCount: parsed.sections.length,
    wordCount: parsed.wordCount,
    warnings: parsed.warnings,
    sections: parsed.sections,
  };
}

describe('PDF documents', () => {
  it('extracts text, headings and real page numbers', async () => {
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf', 'application/pdf');
    expect(parsed.kind).toBe('pdf');
    expect(parsed.pageCount).toBe(2);
    expect(parsed.title).toBe('Cell Division Notes');
    expect(parsed.author).toBe('Mnemo Test');

    expect(parsed.sections.length).toBeGreaterThanOrEqual(2);
    const first = parsed.sections.find((section) => section.page === 1)!;
    const second = parsed.sections.find((section) => section.page === 2)!;
    expect(first.text).toMatch(/Mitosis produces two genetically identical daughter cells/);
    expect(first.heading).toBe('Cell Division');
    expect(second.text).toMatch(/Meiosis produces four haploid gametes/);
    expect(second.heading).toBe('Meiosis');
  });

  it('rejects a corrupt PDF with a clear message', async () => {
    await expect(
      parseUploadedDocument(fixture('corrupt.pdf'), 'corrupt.pdf', 'application/pdf'),
    ).rejects.toBeInstanceOf(DocumentParseError);
    await expect(
      parseUploadedDocument(fixture('corrupt.pdf'), 'corrupt.pdf', 'application/pdf'),
    ).rejects.toThrow(/could not be read|not a valid/i);
  });
});

describe('PPTX and PPT documents', () => {
  it('extracts slide text and slide numbers', async () => {
    const parsed = await parseUploadedDocument(
      fixture('neural-networks.pptx'),
      'neural-networks.pptx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    expect(parsed.kind).toBe('pptx');
    expect(parsed.slideCount).toBe(2);
    expect(parsed.title).toBe('Neural Networks Lecture');
    expect(parsed.sections.some((section) => section.slide === 1 && /Backpropagation/.test(section.text))).toBe(true);
    expect(parsed.sections.some((section) => section.slide === 2 && /Overfitting/.test(section.text))).toBe(true);
    expect(parsed.sections.find((section) => section.slide === 2)?.heading).toBe('Overfitting');
  });

  it('uses the deck order for slide numbers, not the file names', async () => {
    const parsed = await parseUploadedDocument(fixture('reordered.pptx'), 'reordered.pptx');
    expect(parsed.slideCount).toBe(2);
    expect(parsed.sections.find((section) => section.slide === 1)?.heading).toBe('File Two');
    expect(parsed.sections.find((section) => section.slide === 2)?.heading).toBe('File One');
  });

  it('extracts legacy .ppt text without inventing slide numbers', async () => {
    const parsed = await parseUploadedDocument(fixture('photosynthesis.ppt'), 'photosynthesis.ppt', 'application/vnd.ms-powerpoint');
    expect(parsed.kind).toBe('ppt');
    expect(parsed.sections[0].text).toMatch(/Calvin cycle/);
    expect(parsed.sections.every((section) => section.slide === null)).toBe(true);
    expect(parsed.warnings.join(' ')).toMatch(/slide boundaries/i);
  });
});

describe('DOCX documents', () => {
  it('extracts headings, paragraphs and metadata', async () => {
    const parsed = await parseUploadedDocument(
      fixture('biology.docx'),
      'biology.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(parsed.kind).toBe('docx');
    expect(parsed.title).toBe('Photosynthesis Notes');
    expect(parsed.author).toBe('Mnemo Test');
    expect(parsed.sections.some((section) => /Calvin cycle/.test(section.heading ?? ''))).toBe(true);
    expect(parsed.sections.map((section) => section.text).join(' ')).toMatch(/fixes carbon dioxide in the stroma/);
    expect(parsed.sections.every((section) => section.page === null)).toBe(true);
  });
});

describe('upload validation', () => {
  it('rejects a file whose bytes do not match its extension', async () => {
    await expect(parseUploadedDocument(fixture('fake.pdf'), 'fake.pdf', 'application/pdf')).rejects.toThrow(
      /not a valid/i,
    );
  });

  it('rejects unsupported extensions and empty files', async () => {
    await expect(parseUploadedDocument(fixture('fake.pdf'), 'notes.txt', 'text/plain')).rejects.toThrow(
      /Unsupported file type/i,
    );
    await expect(parseUploadedDocument(Buffer.alloc(0), 'empty.pdf', 'application/pdf')).rejects.toThrow(
      /empty/i,
    );
  });

  it('accepts a real DOCX only under a DOCX name', async () => {
    await expect(parseUploadedDocument(fixture('biology.docx'), 'biology.pdf', 'application/pdf')).rejects.toThrow(
      /Word document/i,
    );
  });
});

describe('large documents', () => {
  it('chunks a large file and retrieves only relevant sections', async () => {
    const parsed = await parseUploadedDocument(
      fixture('large-biology.docx'),
      'large-biology.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    const chunks = chunkSections(parsed.sections);
    expect(chunks.length).toBeGreaterThan(10);

    const doc = stored(parsed, 'doc_large123', 'large-biology.docx');
    const result = retrieveDocumentChunks([doc], 'Where does the Calvin cycle fix carbon dioxide?', { limit: 4 });
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(result.chunks.length).toBeLessThanOrEqual(4);
    expect(result.chunks.map((chunk) => chunk.text).join(' ')).toMatch(/Calvin cycle/);

    const context = formatDocumentContext(result.chunks);
    expect(context.length).toBeLessThanOrEqual(9000 + 1000);
    expect(context.length).toBeLessThan(parsed.sections.map((section) => section.text).join('').length);
  });
});

describe('document questions and sources', () => {
  it('answers from uploaded content with a checked page reference and keeps memory separate', async () => {
    const { service } = tempService();
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    service.add('ws_test', 'biology.pdf', parsed, 100);

    const e = engine();
    let promptContext = '';
    const turn = await handleTurn(e, {
      message: 'Explain mitosis in simple language.',
      documents: { search: (question) => service.search('ws_test', question, 'owner') },
      composer: async (_question, _memories, _learning, _history, documents) => {
        promptContext = documents ?? '';
        return 'From your document: Mitosis produces two identical daughter cells [Doc: biology.pdf, p. 1].\n\nGeneral knowledge: this keeps the organism growing.';
      },
    });

    expect(promptContext).toMatch(/Mitosis produces two genetically identical daughter cells/);
    expect(promptContext).toMatch(/page 1/);
    expect(turn.assistantMessage.mode).toBe('llm');
    expect(turn.assistantMessage.text).toMatch(/From your document/);
    expect(turn.assistantMessage.sources?.[0]).toMatchObject({
      documentName: 'biology.pdf',
      page: 1,
      slide: null,
    });
    expect(turn.assistantMessage.trace?.some((step) => /kept separate/i.test(step.label))).toBe(true);
    expect(turn.assistantMessage.trace?.some((step) => /citation\(s\) match/i.test(step.detail))).toBe(true);

    // Uploading and asking did not create a personal memory.
    expect(e.state.memories).toHaveLength(0);
    expect(turn.assistantMessage.usedMemories).toHaveLength(0);
  });

  it('treats "summarise this document" as a document question, not small talk', async () => {
    const { service } = tempService();
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    service.add('ws_test', 'biology.pdf', parsed, 100);
    let called = false;
    const turn = await handleTurn(engine(), {
      message: 'Summarise this document.',
      documents: { search: (question) => service.search('ws_test', question, 'owner') },
      composer: async () => {
        called = true;
        return 'Summary text [Doc: biology.pdf, p. 1].';
      },
    });
    expect(called).toBe(true);
    expect(turn.assistantMessage.mode).toBe('llm');
    expect(turn.assistantMessage.sources?.length).toBeGreaterThan(0);
  });

  it('treats a question with a leading document phrase as a document question', async () => {
    const { service } = tempService();
    const parsed = await parseUploadedDocument(fixture('neural-networks.pptx'), 'neural-networks.pptx');
    service.add('ws_test', 'neural-networks.pptx', parsed, 100);
    let called = false;
    const turn = await handleTurn(engine(), {
      message: 'In neural-networks.pptx, what does slide 2 say about overfitting? Cite the slide number.',
      documents: { search: (question) => service.search('ws_test', question, 'owner') },
      composer: async () => {
        called = true;
        return 'Slide 2 explains overfitting [Doc: neural-networks.pptx, slide 2].';
      },
    });
    expect(called).toBe(true);
    expect(turn.assistantMessage.mode).toBe('llm');
    expect(turn.assistantMessage.sources?.some((source) => source.slide === 2)).toBe(true);
  });

  it('keeps a named document search inside that document', async () => {
    const { service } = tempService();
    const pdf = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    const docx = await parseUploadedDocument(fixture('biology.docx'), 'biology.docx');
    const large = await parseUploadedDocument(fixture('large-biology.docx'), 'large-biology.docx');
    service.add('ws_test', 'biology.pdf', pdf, 10);
    service.add('ws_test', 'biology.docx', docx, 10);
    service.add('ws_test', 'large-biology.docx', large, 10);
    const result = service.search('ws_test', 'Summarise biology.pdf. Cite the page numbers.', 'owner');
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(result.chunks.every((chunk) => chunk.documentName === 'biology.pdf')).toBe(true);

    const revision = service.search('ws_test', 'Create revision notes from large-biology.docx.', 'owner');
    expect(revision.chunks.length).toBeGreaterThan(0);
    expect(revision.chunks.every((chunk) => chunk.documentName === 'large-biology.docx')).toBe(true);
  });

  it('removes a fabricated page reference instead of showing it', async () => {
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    const doc = stored(parsed, 'doc_abc12345', 'biology.pdf');
    const result = retrieveDocumentChunks([doc], 'Explain cell division and meiosis', { limit: 4 });
    expect(result.chunks.length).toBeGreaterThan(0);

    const check = verifyCitations(
      'Real [Doc: biology.pdf, p. 1], wrong page [Doc: biology.pdf, p. 9], wrong file [Doc: other.pdf, p. 2].',
      result.chunks,
    );
    expect(check.text).toContain('[Doc: biology.pdf, p. 1]');
    expect(check.text).toMatch(/unverified reference removed/);
    expect(check.rejected).toHaveLength(2);
    expect(check.cited).toHaveLength(1);
  });

  it('uses several uploaded documents for one question', async () => {
    const { service } = tempService();
    const biology = await parseUploadedDocument(fixture('biology.docx'), 'biology.docx');
    const physics = await parseUploadedDocument(fixture('physics.docx'), 'physics.docx');
    service.add('ws_multi', 'biology.docx', biology, 10);
    service.add('ws_multi', 'physics.docx', physics, 10);

    const result = service.search('ws_multi', 'Compare photosynthesis with Newton second law and acceleration.', 'owner');
    expect(new Set(result.chunks.map((chunk) => chunk.docId)).size).toBe(2);
    expect(result.chunks.some((chunk) => /photosynthesis/i.test(chunk.text))).toBe(true);
    expect(result.chunks.some((chunk) => /Newton second law/i.test(chunk.text))).toBe(true);

    const sources = sourcesFromChunks(result.chunks);
    expect(new Set(sources.map((source) => source.documentName)).size).toBe(2);
  });

  it('refuses documents to an agent that is not allowed to read them', () => {
    const { service } = tempService();
    const parsed = {
      kind: 'docx' as const,
      title: 'Private',
      author: null,
      pageCount: null,
      slideCount: null,
      sections: [{ index: 0, heading: null, page: null, slide: null, text: 'Secret revision text about enzymes.' }],
      wordCount: 6,
      warnings: [],
    };
    service.add('ws_test', 'private.docx', parsed, 10);
    const denied = service.search('ws_test', 'Explain enzymes.', 'agent.assistant');
    expect(denied.chunks).toHaveLength(0);
    expect(denied.blockedReason).toMatch(/not allowed/i);
    const allowed = service.search('ws_test', 'Explain enzymes.', 'agent.study');
    expect(allowed.chunks.length).toBeGreaterThan(0);
  });
});

describe('isolation and deletion', () => {
  it('never lets one workspace list, read or delete another workspace document', async () => {
    const { service } = tempService();
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    const summary = service.add('ws_owner', '../../private/biology.pdf', parsed, 100);

    expect(summary.name).toBe('biology.pdf');
    expect(service.list('ws_owner')).toHaveLength(1);
    expect(service.list('ws_other')).toHaveLength(0);
    expect(service.get('ws_other', summary.id)).toBeNull();
    expect(service.delete('ws_other', summary.id)).toBeNull();
    expect(service.get('ws_owner', summary.id)).not.toBeNull();

    expect(() => service.get('../escape', summary.id)).toThrow(/Invalid workspace/i);
    expect(() => service.get('ws_owner', '../secret')).toThrow(/Invalid document id/i);
  });

  it('stores extracted text in a private file', async () => {
    const { service, dir } = tempService();
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    const summary = service.add('ws_owner', 'biology.pdf', parsed, 100);
    const file = join(dir, 'ws_owner', `${summary.id}.json`);
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/Mitosis/);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'ws_owner')).mode & 0o777).toBe(0o700);
    }
  });

  it('deletes the text, the retrieval index and answers that quoted the document', async () => {
    const { service, dir } = tempService();
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    const summary = service.add('ws_test', 'biology.pdf', parsed, 100);
    const e = engine();

    const turn = await handleTurn(e, {
      message: 'Explain mitosis in simple language.',
      documents: { search: (question) => service.search('ws_test', question, 'owner') },
      composer: async () => 'Mitosis makes two identical cells [Doc: biology.pdf, p. 1].',
    });
    expect(turn.assistantMessage.sources?.length).toBeGreaterThan(0);

    const removed = service.delete('ws_test', summary.id)!;
    const scrubbed = service.scrubConversations(e, removed.id, removed.name);
    expect(scrubbed).toBe(1);
    expect(service.get('ws_test', summary.id)).toBeNull();
    expect(service.search('ws_test', 'Explain mitosis.', 'owner').chunks).toHaveLength(0);
    expect(readdirSync(join(dir, 'ws_test'))).toHaveLength(0);

    const answer = e.state.conversations[0].messages[1];
    expect(answer.text).toMatch(/source document was deleted/i);
    expect(answer.sources ?? []).toHaveLength(0);
    expect(JSON.stringify(e.state.conversations)).not.toContain('Mitosis makes two identical cells');
  });
});

describe('model failure', () => {
  it('falls back to document excerpts when the model call fails', async () => {
    const { service } = tempService();
    const parsed = await parseUploadedDocument(fixture('biology.pdf'), 'biology.pdf');
    service.add('ws_test', 'biology.pdf', parsed, 100);
    const e = engine();

    const turn = await handleTurn(e, {
      message: 'Explain mitosis in simple language.',
      documents: { search: (question) => service.search('ws_test', question, 'owner') },
      extractorLabel: 'llm',
      composer: async () => {
        throw new Error('Gemini did not answer within 45000 ms.');
      },
    });

    expect(turn.assistantMessage.mode).toBe('deterministic');
    expect(turn.assistantMessage.text).toMatch(/Mitosis produces two genetically identical daughter cells/);
    expect(turn.assistantMessage.text).toMatch(/Gemini did not answer/);
    expect(turn.assistantMessage.sources?.[0].page).toBe(1);
    expect(turn.fallbackReason).toMatch(/did not answer/);
  });

  it('reports a Gemini connection failure before an answer is invented', async () => {
    const config = readLlmConfig({
      GEMINI_API_KEY: 'test-key-not-real',
      GEMINI_MODEL: 'gemini-3.5-flash',
      LLM_RETRIES: '0',
      LLM_TIMEOUT_MS: '1000',
    });
    const failingFetch = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;

    await expect(
      composeAnswerWithLlm('Explain mitosis', [], config, failingFetch, undefined, undefined, 'Document excerpt'),
    ).rejects.toThrow(/Could not reach Gemini/);
  });
});
