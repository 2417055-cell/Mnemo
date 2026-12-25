/**
 * Practice generation (MCQ and viva).
 *
 * Questions are built from the student's uploaded document excerpts only. Each
 * excerpt is numbered S1..Sn and the model must name the excerpt it used, so a
 * citation is always mapped back to real extracted text. Page and slide numbers
 * come from the document record, never from the model.
 *
 * Without a model key a small deterministic builder writes cloze questions and
 * viva prompts from the same excerpts and labels the result deterministic.
 */

import type { DocumentKind } from './documents';

export type PracticeKind = 'mcq' | 'viva';

export interface PracticeSource {
  docId: string;
  documentName: string;
  citeName: string;
  kind: DocumentKind;
  page: number | null;
  slide: number | null;
  heading: string | null;
}

export interface PracticeExcerpt extends PracticeSource {
  /** S1, S2 … used by the model to point at one excerpt. */
  ref: string;
  text: string;
}

export interface McqQuestion {
  id: string;
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  source: PracticeSource | null;
}

export interface VivaQuestion {
  id: string;
  question: string;
  answer: string;
  source: PracticeSource | null;
}

export type PracticeQuestion = McqQuestion | VivaQuestion;

export function practiceSourceLabel(source: PracticeSource | null): string {
  if (!source) return 'Your document';
  const place =
    source.page !== null ? `p. ${source.page}` : source.slide !== null ? `slide ${source.slide}` : null;
  return place ? `${source.documentName} · ${place}` : source.documentName;
}

/** Short, stable id for a generated question. */
function questionId(prefix: string, index: number): string {
  return `${prefix}_${index + 1}`;
}

export function buildPracticePrompt(
  kind: PracticeKind,
  count: number,
  excerpts: PracticeExcerpt[],
): { system: string; user: string } {
  const context = excerpts
    .map((excerpt) => `[${excerpt.ref}] ${practiceSourceLabel(excerpt)}${excerpt.heading ? ` — ${excerpt.heading}` : ''}\n${excerpt.text}`)
    .join('\n\n');

  if (kind === 'mcq') {
    return {
      system: [
        'You write multiple-choice practice questions for one student from their uploaded study document.',
        'Use only the numbered excerpts below. Do not use outside knowledge.',
        'Return JSON only, with this exact shape:',
        '{"questions":[{"question":string,"options":[string,string,string,string],"answer":0,"explanation":string,"source":"S1"}]}',
        'Rules:',
        '- Exactly four options per question, and exactly one correct option.',
        '- "answer" is the zero-based index of the correct option.',
        '- Wrong options must be plausible and must not be true according to the excerpts.',
        '- The explanation says why the answer is correct in one or two sentences.',
        '- "source" names the excerpt used, for example "S2".',
        '- Do not repeat a question. Write clear, exam-style wording.',
      ].join('\n'),
      user: `Write ${count} MCQs from these excerpts:\n\n${context}`,
    };
  }

  return {
    system: [
      'You write viva (oral exam) practice questions for one student from their uploaded study document.',
      'Use only the numbered excerpts below. Do not use outside knowledge.',
      'Return JSON only, with this exact shape:',
      '{"questions":[{"question":string,"answer":string,"source":"S1"}]}',
      'Rules:',
      '- The question must be answerable out loud in under one minute.',
      '- The answer is a spoken-style model answer of two to four sentences.',
      '- "source" names the excerpt used, for example "S3".',
      '- Do not repeat a question. Move from basic to advanced.',
    ].join('\n'),
    user: `Write ${count} viva questions with answers from these excerpts:\n\n${context}`,
  };
}

function cleanJson(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  return start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
}

function sourceFor(ref: unknown, excerpts: PracticeExcerpt[]): PracticeSource | null {
  if (typeof ref !== 'string') return null;
  const match = /s\s*(\d+)/i.exec(ref);
  if (match) {
    const index = Number(match[1]) - 1;
    return excerpts[index] ?? null;
  }
  const byName = excerpts.find((excerpt) => excerpt.documentName === ref);
  if (!byName) return null;
  return byName;
}

function withoutRef(excerpt: PracticeExcerpt): PracticeSource {
  const { ref: _ref, text: _text, ...source } = excerpt;
  return source;
}

/** The model sometimes writes "S1" in the text. Show the real document label instead. */
function cleanRefs(text: string, excerpts: PracticeExcerpt[]): string {
  return text.replace(/\bS(\d{1,2})\b/g, (match, digits: string) => {
    const excerpt = excerpts[Number(digits) - 1];
    return excerpt ? practiceSourceLabel(excerpt) : match;
  });
}

function answerIndex(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 4) return value;
  if (typeof value === 'string') {
    const letter = value.trim().toUpperCase();
    if (letter.length === 1 && letter >= 'A' && letter <= 'D') return letter.charCodeAt(0) - 65;
    const number = Number(letter);
    if (Number.isInteger(number) && number >= 0 && number < 4) return number;
  }
  return -1;
}

/**
 * Parse a model answer into questions. A question with a bad shape, a missing
 * citation or a wrong option count is dropped instead of shown with a guess.
 */
export function parsePracticeJson(
  kind: PracticeKind,
  raw: string,
  excerpts: PracticeExcerpt[],
  limit: number,
): PracticeQuestion[] {
  let parsed: { questions?: unknown };
  try {
    parsed = JSON.parse(cleanJson(raw)) as { questions?: unknown };
  } catch {
    throw new Error('The model did not return practice questions in the expected JSON shape.');
  }
  const list = Array.isArray(parsed.questions) ? parsed.questions : [];
  const out: PracticeQuestion[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const question = typeof record.question === 'string' ? record.question.trim() : '';
    if (question.length < 8 || question.length > 600) continue;
    const source = sourceFor(record.source, excerpts);
    if (!source) continue;

    if (kind === 'mcq') {
      if (!Array.isArray(record.options) || record.options.length !== 4) continue;
      const options = record.options.map((option) => (typeof option === 'string' ? option.trim() : ''));
      if (options.some((option) => option.length === 0 || option.length > 300)) continue;
      if (new Set(options.map((option) => option.toLowerCase())).size !== 4) continue;
      const correct = answerIndex(record.answer);
      if (correct < 0) continue;
      const explanation =
        typeof record.explanation === 'string' && record.explanation.trim().length > 0
          ? cleanRefs(record.explanation.trim(), excerpts).slice(0, 600)
          : 'This option matches the cited part of your document.';
      out.push({
        id: questionId('mcq', out.length),
        question: cleanRefs(question, excerpts),
        options: options.map((option) => cleanRefs(option, excerpts)),
        answerIndex: correct,
        explanation,
        source,
      });
    } else {
      const answer = typeof record.answer === 'string' ? record.answer.trim() : '';
      if (answer.length < 10 || answer.length > 1600) continue;
      out.push({
        id: questionId('viva', out.length),
        question: cleanRefs(question, excerpts),
        answer: cleanRefs(answer, excerpts),
        source,
      });
    }
    if (out.length >= limit) break;
  }

  if (out.length === 0) {
    throw new Error('The model returned no usable practice questions. Try again.');
  }
  return out;
}

function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 40 && sentence.length <= 260);
}

function rotate<T>(items: T[], start: number): T[] {
  return [...items.slice(start), ...items.slice(0, start)];
}

/**
 * Deterministic builder: cloze MCQs and explain-style viva questions taken from
 * the excerpts. No text is invented; every correct answer is a word from the
 * source sentence.
 */
export function deterministicPractice(
  kind: PracticeKind,
  count: number,
  excerpts: PracticeExcerpt[],
): PracticeQuestion[] {
  const out: PracticeQuestion[] = [];

  if (kind === 'viva') {
    for (const excerpt of excerpts) {
      const heading = excerpt.heading?.trim() || sentencesOf(excerpt.text)[0]?.replace(/[.!?]$/, '') || '';
      if (heading.length < 8) continue;
      out.push({
        id: questionId('viva', out.length),
        question: `Explain ${heading.charAt(0).toLowerCase()}${heading.slice(1)}.`,
        answer: excerpt.text.trim().slice(0, 900),
        source: withoutRef(excerpt),
      });
      if (out.length >= count) break;
    }
    if (out.length === 0) {
      throw new Error('This document has too little text for viva questions. Upload a document with more text.');
    }
    return out;
  }

  const all = excerpts.flatMap((excerpt) => sentencesOf(excerpt.text).map((sentence) => ({ excerpt, sentence })));
  if (all.length === 0) {
    throw new Error('This document has too little text for MCQs. Upload a document with more text.');
  }

  for (let round = 0; round < 4 && out.length < count; round += 1) {
    for (const { excerpt, sentence } of all) {
      if (out.length >= count) break;
      const words = [...new Set(sentence.split(/\s+/).map((word) => word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')))]
        .filter((word) => word.length >= 5 && !/^(which|their|there|these|those|about|where|other|using|between)$/i.test(word));
      if (words.length < 4) continue;
      const answer = words[round % words.length];
      const blanked = sentence.replace(new RegExp(`\\b${answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`), '_____');
      if (!blanked.includes('_____')) continue;
      const distractors = rotate(words.filter((word) => word !== answer), round).slice(0, 3);
      if (distractors.length < 3) continue;
      const answerIndexValue = round % 4;
      const options = [...distractors];
      options.splice(answerIndexValue, 0, answer);
      out.push({
        id: questionId('mcq', out.length),
        question: `Complete this sentence from ${practiceSourceLabel(excerpt)}:\n“${blanked}”`,
        options,
        answerIndex: answerIndexValue,
        explanation: `The sentence reads: “${sentence}”`,
        source: withoutRef(excerpt),
      });
    }
  }

  if (out.length === 0) {
    throw new Error('This document has too little text for MCQs. Upload a document with more text.');
  }
  return out.slice(0, count);
}
