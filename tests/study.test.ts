import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { detectStudyTask, STUDY_ACTIONS, studyFallbackNote, studyInstructions } from '../shared/study';
import { citationName, retrieveDocumentChunks, type ParsedDocument, type StoredDocument } from '../shared/documents';
import { composeAnswerWithLlm, readLlmConfig, type LlmConfig } from '../shared/llm';
import { DocumentService } from '../server/document-store';

const tempDirs: string[] = [];

function tempService(): DocumentService {
  const dir = mkdtempSync(join(tmpdir(), 'mnemo-study-'));
  tempDirs.push(dir);
  return new DocumentService(dir);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function parsed(title: string, text: string, pages: number[]): ParsedDocument {
  return {
    kind: 'pdf',
    title,
    author: null,
    pageCount: pages.length,
    slideCount: null,
    sections: pages.map((page, index) => ({
      index,
      heading: index === 0 ? title : null,
      page,
      slide: null,
      text: index === 0 ? `${title}\n${text}` : text,
    })),
    wordCount: text.split(/\s+/).length,
    warnings: [],
  };
}

function stored(id: string, name: string, text: string): StoredDocument {
  const doc = parsed(name.replace(/\.[a-z]+$/i, ''), text, [1]);
  return {
    id,
    name,
    citeName: citationName(name),
    kind: 'pdf',
    mime: 'application/pdf',
    size: 100,
    uploadedAt: '2026-01-01T00:00:00.000Z',
    title: doc.title,
    author: null,
    pageCount: doc.pageCount,
    slideCount: null,
    sectionCount: doc.sections.length,
    wordCount: doc.wordCount,
    warnings: [],
    sections: doc.sections,
  };
}

const BIOLOGY = stored(
  'doc_bio00001',
  'biology.pdf',
  'Mitosis is cell division that makes two identical daughter cells. The four phases are prophase, metaphase, anaphase and telophase.',
);
const PHYSICS = stored(
  'doc_phy00001',
  'physics.pdf',
  'Newton second law says force equals mass times acceleration. Acceleration grows when force grows.',
);

describe('study task detection', () => {
  const cases: [string, string][] = [
    ['Summarise this document.', 'summarise'],
    ['Give me a summary of chapter 3.', 'summarise'],
    ['Explain this topic in simple language.', 'simple'],
    ['Explain it like I am new to the subject.', 'simple'],
    ['Give a detailed, step-by-step explanation.', 'detailed'],
    ['Generate 8 important exam questions with answers.', 'exam-questions'],
    ['Generate 5 MCQs with four options.', 'mcq'],
    ['Make a multiple choice quiz from the slides.', 'mcq'],
    ['Generate viva questions and answers.', 'viva'],
    ['Create revision notes from this document.', 'revision'],
    ['Explain the concepts with practical examples.', 'examples'],
    ['Compare mitosis and meiosis.', 'compare'],
    ['List the key terms and definitions.', 'terminology'],
  ];

  for (const [message, task] of cases) {
    it(`maps "${message}" to ${task}`, () => {
      expect(detectStudyTask(message)).toBe(task);
    });
  }

  it('returns general for a message without a study task', () => {
    expect(detectStudyTask('What should I study today?')).toBe('general');
    expect(detectStudyTask('remember that I am preparing for GATE 2028')).toBe('general');
  });

  it('offers one suggested action for each of the eight study tasks', () => {
    expect(STUDY_ACTIONS).toHaveLength(8);
    expect(new Set(STUDY_ACTIONS.map((action) => action.id)).size).toBe(8);
    for (const action of STUDY_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(2);
      expect(action.prompt.length).toBeGreaterThan(20);
      expect(detectStudyTask(action.prompt)).toBe(action.id);
    }
  });

  it('asks for four options, an answer and an explanation in an MCQ answer', () => {
    const rules = studyInstructions('mcq');
    expect(rules).toContain('four options');
    expect(rules).toContain('Answer: B');
    expect(rules).toContain('Why:');
    expect(studyInstructions('general')).toBe('');
    expect(studyFallbackNote('mcq')).toMatch(/quotes extracted document text/);
    expect(studyFallbackNote('general')).toBe('');
  });
});

describe('document scope', () => {
  it('searches every document when no scope is given', () => {
    const result = retrieveDocumentChunks([BIOLOGY, PHYSICS], 'What does the document say about force and acceleration?');
    expect(result.available).toBe(2);
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(result.chunks.every((chunk) => chunk.docId === PHYSICS.id)).toBe(true);
  });

  it('keeps the answer inside the picked documents', () => {
    const result = retrieveDocumentChunks(
      [BIOLOGY, PHYSICS],
      'Summarise this document.',
      { documentIds: [PHYSICS.id] },
    );
    expect(result.documentIntent).toBe(true);
    expect(result.available).toBe(1);
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(new Set(result.chunks.map((chunk) => chunk.docId))).toEqual(new Set([PHYSICS.id]));
  });

  it('returns nothing when the picked document is gone', () => {
    const result = retrieveDocumentChunks([BIOLOGY], 'Summarise this document.', {
      documentIds: ['doc_missing01'],
    });
    expect(result.available).toBe(0);
    expect(result.chunks).toEqual([]);
  });

  it('applies the scope after the agent permission check', () => {
    const service = tempService();
    service.add('study-workspace', 'biology.pdf', parsed('Biology', BIOLOGY.sections[0].text, [1]));
    const list = service.list('study-workspace');
    const id = list[0].id;

    const allowed = service.search('study-workspace', 'Summarise this document.', 'agent.study', 6, [id]);
    expect(allowed.chunks.length).toBeGreaterThan(0);

    const denied = service.search('study-workspace', 'Summarise this document.', 'agent.career', 6, [id]);
    expect(denied.chunks).toEqual([]);
    expect(denied.blockedReason).toMatch(/not allowed to read study documents/);
  });
});

function geminiConfig(): LlmConfig {
  const config = readLlmConfig({
    GEMINI_API_KEY: 'test-key-not-real',
    GEMINI_MODEL: 'gemini-test-model',
    LLM_RETRIES: '0',
    LLM_TIMEOUT_MS: '5000',
  });
  config.retryDelayMs = 0;
  return config;
}

describe('study answers with the model', () => {
  it('adds the task shape and the learning context to the prompt', async () => {
    const requests: { body: string }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      requests.push({ body: String(init.body) });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Q1. ... Answer: B' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await composeAnswerWithLlm(
      'Generate 5 MCQs from this document.',
      [],
      geminiConfig(),
      fetchImpl,
      'Explanation preference: use short examples.',
      undefined,
      '### biology.pdf — page 1\nMitosis makes two identical daughter cells.',
    );

    expect(requests).toHaveLength(1);
    const body = requests[0].body;
    expect(body).toContain('multiple-choice questions');
    expect(body).toContain('four options');
    expect(body).toContain('Explanation preference: use short examples.');
    expect(body).toContain('Mitosis makes two identical daughter cells.');
    expect(body).toContain('Personalisation rules');
  });

  it('does not add a task block for a general question', async () => {
    const requests: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      requests.push(String(init.body));
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Answer.' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await composeAnswerWithLlm('What should I study today?', [], geminiConfig(), fetchImpl);
    expect(requests[0].toLowerCase()).not.toContain('multiple-choice questions');
  });
});
