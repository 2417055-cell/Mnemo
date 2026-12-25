import { describe, expect, it } from 'vitest';
import { retrieveDocumentChunks, type StoredDocument } from '../shared/documents';
import {
  deterministicPractice,
  parsePracticeJson,
  type PracticeExcerpt,
} from '../shared/practice';

const doc: StoredDocument = {
  id: 'doc_test1234',
  name: 'biology.pdf',
  citeName: 'biology.pdf',
  kind: 'pdf',
  mime: 'application/pdf',
  size: 100,
  uploadedAt: '2026-01-01T00:00:00.000Z',
  title: 'Cell Division Notes',
  author: null,
  pageCount: 2,
  slideCount: null,
  sectionCount: 2,
  wordCount: 40,
  warnings: [],
  sections: [
    {
      index: 0,
      heading: 'Cell Division',
      page: 1,
      slide: null,
      text: 'Mitosis produces two genetically identical daughter cells. The cell cycle has growth and synthesis phases.',
    },
    {
      index: 1,
      heading: 'Meiosis',
      page: 2,
      slide: null,
      text: 'Meiosis produces four haploid gametes. Crossing over increases genetic variation in the offspring.',
    },
  ],
};

const excerpts: PracticeExcerpt[] = doc.sections.map((section, index) => ({
  ref: `S${index + 1}`,
  docId: doc.id,
  documentName: doc.name,
  citeName: doc.citeName,
  kind: doc.kind,
  page: section.page,
  slide: section.slide,
  heading: section.heading,
  text: section.text,
}));

describe('scoped study questions', () => {
  it('uses the leading sections of an explicitly selected document when no term matches', () => {
    const question = 'Explain the main topic of this document in simple language, as if I am new to it.';
    const result = retrieveDocumentChunks([doc], question, { documentIds: [doc.id] });
    expect(result.documentIntent).toBe(true);
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(result.chunks.map((chunk) => chunk.text).join(' ')).toMatch(/Mitosis|Meiosis/);
  });
});

describe('practice parsing', () => {
  it('maps the model excerpt reference to the real page and removes internal refs from the text', () => {
    const raw = JSON.stringify({
      questions: [
        {
          question: 'What does mitosis produce?',
          options: ['Two identical cells', 'Four gametes', 'No cells', 'One cell'],
          answer: 0,
          explanation: 'As stated in S1, mitosis makes two identical cells.',
          source: 'S1',
        },
      ],
    });
    const [question] = parsePracticeJson('mcq', raw, excerpts, 5);
    expect(question).toMatchObject({ answerIndex: 0 });
    if (!('explanation' in question)) throw new Error('expected an MCQ');
    expect(question.source?.page).toBe(1);
    expect(question.explanation).toContain('biology.pdf · p. 1');
    expect(question.explanation).not.toMatch(/\bS1\b/);
  });

  it('drops a question that does not name a real excerpt', () => {
    const raw = JSON.stringify({
      questions: [
        { question: 'What does mitosis produce?', options: ['a', 'b', 'c', 'd'], answer: 0, explanation: 'x', source: 'S9' },
        { question: 'What does meiosis produce?', options: ['a', 'b', 'c', 'd'], answer: 1, explanation: 'y', source: 'S2' },
      ],
    });
    const parsed = parsePracticeJson('mcq', raw, excerpts, 5);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].source?.page).toBe(2);
  });

  it('builds deterministic questions from document text only', () => {
    const questions = deterministicPractice('mcq', 1, excerpts);
    expect(questions).toHaveLength(1);
    const first = questions[0];
    if (!('options' in first)) throw new Error('expected an MCQ');
    expect(first.question).toMatch(/biology\.pdf/);
    expect(first.options[first.answerIndex].length).toBeGreaterThan(2);
  });
});
