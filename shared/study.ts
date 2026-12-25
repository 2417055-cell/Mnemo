/**
 * Study assistance: task detection and answer shape.
 *
 * A student writes study tasks in many ways ("summarise this", "give me
 * MCQs", "explain like I am new"). This module maps the message to one task
 * so the answer prompt can ask for the right shape. It never writes content
 * itself, and it adds no new store.
 */

export type StudyTask =
  | 'summarise'
  | 'simple'
  | 'detailed'
  | 'exam-questions'
  | 'mcq'
  | 'viva'
  | 'revision'
  | 'examples'
  | 'compare'
  | 'terminology'
  | 'general';

export interface StudyAction {
  id: StudyTask;
  label: string;
  /** Sent as the student message when the chip is used. */
  prompt: string;
}

/** Suggested study actions shown in the chat, in teaching order. */
export const STUDY_ACTIONS: StudyAction[] = [
  {
    id: 'summarise',
    label: 'Summarise',
    prompt: 'Summarise this document in 6 short bullet points. Cite the page or slide for each point.',
  },
  {
    id: 'simple',
    label: 'Explain simply',
    prompt: 'Explain the main topic of this document in simple language, as if I am new to it.',
  },
  {
    id: 'detailed',
    label: 'Detailed explanation',
    prompt: 'Give a detailed, step-by-step explanation of the main topic in this document.',
  },
  {
    id: 'exam-questions',
    label: 'Exam questions',
    prompt: 'Generate 8 important exam questions from this document, with short model answers.',
  },
  {
    id: 'mcq',
    label: 'MCQs',
    prompt:
      'Generate 5 MCQs from this document. Give four options for each question, the correct answer and a short explanation.',
  },
  {
    id: 'viva',
    label: 'Viva Q&A',
    prompt: 'Generate 6 viva questions with answers from this document.',
  },
  {
    id: 'revision',
    label: 'Revision notes',
    prompt: 'Create revision notes from this document, grouped by topic.',
  },
  {
    id: 'examples',
    label: 'Examples',
    prompt: 'Explain the key concepts in this document with practical examples.',
  },
];

const patterns: [StudyTask, RegExp][] = [
  ['mcq', /\b(mcqs?|multiple[-\s]?choice|objective (?:questions?|test)|quiz)\b/i],
  ['viva', /\b(viva|oral (?:exam|questions?|test))\b/i],
  ['exam-questions', /\b(important|expected|exam(?:ination)?|board|university)\b[^.?!]*\bquestions?\b|\bquestion bank\b/i],
  ['revision', /\b(revision|revise|quick notes|cheat sheet|summary notes)\b/i],
  ['summarise', /\b(summari[sz]e|summary|overview|key points|main points|tl;?dr)\b/i],
  ['compare', /\b(compare|contrast|difference between|versus|vs\.?)\b/i],
  ['terminology', /\b(terminolog\w*|glossary|define|definitions?|key terms)\b/i],
  ['examples', /\b(practical example|real[-\s]?life example|examples?|apply|application)\b/i],
  ['simple', /\b(simple language|simply|in simple|easy words|like i am (?:new|five|5)|beginner|eli5|basic)\b/i],
  ['detailed', /\b(detailed|in depth|deep dive|step[-\s]by[-\s]step|advanced)\b/i],
];

/** Map one student message to a study task. `general` when nothing matches. */
export function detectStudyTask(question: string): StudyTask {
  const text = question.trim();
  if (!text) return 'general';
  for (const [task, pattern] of patterns) {
    if (pattern.test(text)) return task;
  }
  return 'general';
}

/**
 * Answer-shape instructions for the model. Empty for a general question.
 * These rules say what to write, never what the document says.
 */
export function studyInstructions(task: StudyTask): string {
  switch (task) {
    case 'summarise':
      return 'Study task: summary. Open with one sentence that names the topic. Then give 5 to 8 short bullet points in the order of the document. Cite each point with its page or slide.';
    case 'simple':
      return 'Study task: simple explanation. Use short sentences and common words. Define each technical term once, in brackets. Give one everyday example. Keep the whole answer under 300 words. Cite the page or slide for each fact.';
    case 'detailed':
      return 'Study task: detailed explanation. Use short headings: What it is, How it works, Step by step, Worked example, Common mistakes. Explain each step fully. Cite the page or slide for each fact.';
    case 'exam-questions':
      return 'Study task: exam questions. Write 8 numbered questions from most to least likely to be asked. Give each a short model answer (2 to 4 sentences) and a likely mark value. Cite the page or slide after each answer.';
    case 'mcq':
      return 'Study task: multiple-choice questions. For each question write exact layout:\nQ1. question text\nA) option\nB) option\nC) option\nD) option\nAnswer: B\nWhy: one sentence.\nUse four options, one correct answer, and make the wrong options plausible. Cite the page or slide for each question.';
    case 'viva':
      return 'Study task: viva questions. Write numbered questions an examiner would ask out loud. Give each a spoken-style answer of 2 to 4 sentences, then a likely follow-up question. Cite the page or slide.';
    case 'revision':
      return 'Study task: revision notes. Group the notes under short topic headings. Use bullets of one line each. Add a final "Remember this" list of 3 to 5 key facts. Cite the page or slide for each group.';
    case 'examples':
      return 'Study task: concept explanation with examples. For each key concept give a one-sentence definition, then two practical examples: one everyday and one exam-style. Say what the example shows. Cite the page or slide.';
    case 'compare':
      return 'Study task: comparison. Give a short table or a point-by-point list of similarities and differences. End with one sentence that says which one to use and when. Cite the page or slide.';
    case 'terminology':
      return 'Study task: terminology. List each key term as "Term: one-sentence definition" followed by an example. Keep the list in the order of the document. Cite the page or slide.';
    default:
      return '';
  }
}

/** Honest note for a reply that could not use the model. */
export function studyFallbackNote(task: StudyTask): string {
  if (task === 'general') return '';
  return [
    'The model was not used, so Mnemo cannot write generated exercises.',
    'The reply quotes extracted document text instead. Turn the model on for the full task.',
  ].join(' ');
}
