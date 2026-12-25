/**
 * Deterministic classifier.
 *
 * This module uses keyword rules. It never calls a model, so its output is
 * labelled deterministic everywhere in the product. When an LLM adapter is
 * configured, the server uses the model for extraction instead and marks the
 * result as `llm`.
 */

import type { MemoryCategory, MemorySource, NewMemoryInput, Origin } from './types';
import { clamp, nowIso, tokenize } from './utils';

interface SubjectRule {
  subject: string;
  category: MemoryCategory;
  patterns: RegExp[];
  tags: string[];
}

export const SUBJECT_RULES: SubjectRule[] = [
  {
    subject: 'user.location',
    category: 'location',
    patterns: [/\b(live|lives|living|reside|residing|moved|move|relocat|based in|location|city|hometown)\b/i, /\b(am|i'm|staying|stayed|visiting) in\b/i],
    tags: ['place'],
  },
  {
    subject: 'user.answer_style',
    category: 'preference',
    patterns: [/\b(answer\w*|respond\w*|repl(y|ies)|explan\w*|detail\w*|short|brief|concise|verbose)\b/i],
    tags: ['communication'],
  },
  {
    subject: 'user.name',
    category: 'identity',
    patterns: [/\b(my name is|call me|i am called|i'm called)\b/i],
    tags: ['profile'],
  },
  {
    subject: 'user.occupation',
    category: 'identity',
    patterns: [/\b(work as|works as|my job|job title|employed|profession|intern at|engineer at)\b/i],
    tags: ['work'],
  },
  {
    subject: 'user.exam_preparation',
    category: 'study',
    patterns: [/\b(gate|jee|neet|upsc|cat exam|gre|ielts|toefl)\b/i, /\bpreparing for (the )?\w* ?(exam|test)\b/i],
    tags: ['exam'],
  },
  {
    subject: 'user.study_focus',
    category: 'study',
    patterns: [/\b(study|studying|course|degree|semester|subject|exam|revision|syllabus|university|college)\b/i],
    tags: ['learning'],
  },
  {
    subject: 'user.career_goal',
    category: 'career',
    patterns: [/\b(career|job hunt|internship|interview|resume|portfolio|apply for|hiring)\b/i],
    tags: ['career'],
  },
  {
    subject: 'user.project',
    category: 'project',
    patterns: [/\b(project|building|hackathon|prototype|repository|codebase|app i)\b/i],
    tags: ['build'],
  },
  {
    subject: 'user.health',
    category: 'health',
    patterns: [/\b(allerg\w*|asthma|medication|medicine|health|diagnos\w*|pain|doctor|sleep|antihistamine)\b/i],
    tags: ['health'],
  },
  {
    subject: 'user.diet',
    category: 'preference',
    patterns: [/\b(vegetarian|vegan|diet|eat|food|cuisine|coffee|tea)\b/i],
    tags: ['food'],
  },
  {
    subject: 'user.language',
    category: 'preference',
    patterns: [/\b(language|english|hindi|marathi|translate)\b/i],
    tags: ['language'],
  },
  {
    subject: 'user.tool_preference',
    category: 'preference',
    patterns: [/\b(tool|editor|framework|library|stack|prefer using|use python|use typescript)\b/i],
    tags: ['tools'],
  },
];

export function inferCategory(content: string): MemoryCategory {
  const rule = SUBJECT_RULES.find((r) => r.patterns.some((p) => p.test(content)));
  return rule?.category ?? 'general';
}

export function inferSubject(content: string, category?: MemoryCategory): string {
  const rule = SUBJECT_RULES.find((r) => r.patterns.some((p) => p.test(content)));
  if (rule) return rule.subject;
  const tokens = tokenize(content).slice(0, 2);
  return `${category ?? 'general'}:${tokens.join('-') || 'unsorted'}`;
}

export function inferTags(content: string, category: MemoryCategory): string[] {
  const rule = SUBJECT_RULES.find((r) => r.patterns.some((p) => p.test(content)));
  return ['auto', category, ...(rule?.tags ?? [])];
}

const INFERENCE_CUE = /\b(maybe|probably|seems|likely|guess|assume|perhaps)\b/i;

export interface ExtractedCandidate {
  content: string;
  category: MemoryCategory;
  subject: string;
  tags: string[];
  origin: Origin;
  confidence: number;
  source: MemorySource;
  rationale: string;
}

/**
 * Extract candidate memories from free text without a model.
 * Returns [] for text that carries no durable fact.
 */
/** A question is never a durable fact. */
const QUESTION_START = /^(what|when|where|who|whom|whose|which|why|how|do|does|did|am|are|is|was|were|can|could|should|will|would|have|has|explain|describe|tell me|remind me|show me)\b/i;

/** Explicit instruction to remember. The rest of the sentence is the fact. */
const REMEMBER_CUE = /^(please\s+)?(remember|note|keep in mind|save|store|don't forget|do not forget)\s+(that\s+|this\s+)?/i;

/** A first-person declarative sentence worth keeping. */
const DECLARATIVE = /\b(i am|i'm|i have|i've|i work|i study|i live|i use|i prefer|i like|i need|i want|i plan|i will|i moved|i've moved|i changed|i started|i finished|i bought|i visited|my \w+ is|my \w+ are)\b/i;

/** Learning progress cues. These come before the general subject rules. */
const LEARNING = {
  strength: /\b(i'?m|i am)\s+(comfortable|good|strong|confident|fine)\s+(with|at|in)\b|\bi understand (?!now)\w/i,
  struggling: /\b(struggl\w*|stuck on|stuck with|weak at|weak in|hard for me|difficult|hard time)\b|\bfind\b[^.,;]{1,40}\b(difficult|hard)\b/i,
  completed: /\b(completed|finished|cleared|covered|mastered|done with|now understand|understood|learnt|learned)\b/i,
  pending: /\b(need|want|have|plan)\s+to\s+(revise|review|learn|study|practice|cover|start)\b|\bhaven'?t (started|begun|covered|revised)\b/i,
};

/**
 * Turn one clause into a topic key, e.g. "backpropagation" or
 * "linear-algebra". Cue words are removed first, so the key is stable across
 * sentences such as "I completed neural networks" and "I am doing neural
 * networks now".
 */
function topicSlugFrom(clause: string): string {
  const cleaned = clause
    .replace(/['’]/g, '')
    .replace(/\b(i|i'm|i am|my|me)\b/gi, ' ')
    .replace(
      /\b(am|is|are|was|were|be|have|has|had|do|does|did|now|really|very|pretty|quite|still|also|again|of|for|the|a|an|this|that)\b/gi,
      ' ',
    )
    .replace(
      /\b(completed|finished|cleared|covered|mastered|done|with|understand|understood|know|learnt|learned|struggling|struggle|stuck|on|weak|at|in|comfortable|good|strong|confident|fine|find|difficult|hard|easy|need|want|to|revise|review|learn|study|practice|start|started|begun)\b/gi,
      ' ',
    )
    .replace(/[^a-zA-Z0-9\s]/g, ' ');
  return cleaned
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['and', 'but', 'from', 'into', 'about', 'over', 'under', 'more', 'less'].includes(w))
    .slice(0, 3)
    .join('-');
}

/** Classify one learning clause, or return null. */
function classifyLearningClause(clause: string): ExtractedCandidate | null {
  const firstPerson = /\b(i|my)\b/i.test(clause);
  if (!firstPerson && !LEARNING.struggling.test(clause)) return null;
  const slug = topicSlugFrom(clause);
  const content = /^(i|my)\b/i.test(clause) ? clause : `I ${clause.charAt(0).toLowerCase()}${clause.slice(1)}`;

  let status: 'completed' | 'struggling' | 'pending' | null = null;
  let subject = '';
  let tags: string[] = ['learning'];

  if (LEARNING.strength.test(clause)) {
    status = 'completed';
    subject = 'user.strength';
    tags = ['learning', 'strength'];
  } else if (LEARNING.struggling.test(clause)) {
    status = 'struggling';
    subject = slug ? `learning.topic.${slug}` : '';
    tags = ['learning', 'struggling'];
  } else if (LEARNING.completed.test(clause)) {
    status = 'completed';
    subject = slug ? `learning.topic.${slug}` : '';
    tags = ['learning', 'completed'];
  } else if (LEARNING.pending.test(clause)) {
    status = 'pending';
    subject = slug ? `learning.topic.${slug}` : '';
    tags = ['learning', 'pending'];
  }

  if (!status || !subject) return null;
  return {
    content,
    category: 'study',
    subject,
    tags,
    origin: 'explicit',
    confidence: 0.9,
    source: { kind: 'user', note: 'deterministic learning extraction', evidence: clause },
    rationale: `The user reported a learning ${status === 'completed' ? 'progress point' : status} for this topic.`,
  };
}

/** One sentence can hold two learning facts, e.g. "Python is easy but stats is hard". */
function extractLearningCandidates(sentence: string): ExtractedCandidate[] {
  const clauses = sentence
    .split(/\s+but\s+|;\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length >= 3);
  const out: ExtractedCandidate[] = [];
  for (const clause of clauses) {
    const candidate = classifyLearningClause(clause);
    if (candidate) out.push(candidate);
  }
  return out;
}

export function isQuestion(text: string): boolean {
  const trimmed = text.trim();
  return /\?\s*$/.test(trimmed) || QUESTION_START.test(trimmed);
}

/**
 * Extract candidate memories from free text without a model.
 * Returns [] for text that carries no durable fact.
 *
 * Rules, in order:
 *  1. questions are dropped;
 *  2. "remember that X" makes X a direct user statement;
 *  3. keyword rules give a stable subject and category;
 *  4. any other first-person declarative is kept under a derived subject.
 */
export function extractDeterministic(text: string): ExtractedCandidate[] {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim().replace(/^[-*]\s*/, ''))
    .filter((s) => s.length >= 8 && s.length <= 400)
    .filter((s) => !isQuestion(s));

  const out: ExtractedCandidate[] = [];
  for (const rawSentence of sentences) {
    const cue = REMEMBER_CUE.test(rawSentence);
    const sentence = cue ? rawSentence.replace(REMEMBER_CUE, '').trim() : rawSentence;
    if (sentence.length < 8) continue;

    const learning = extractLearningCandidates(sentence);
    if (learning.length > 0) {
      out.push(...learning);
      continue;
    }

    const rule = SUBJECT_RULES.find((r) => r.patterns.some((p) => p.test(sentence)));
    const declared = DECLARATIVE.test(sentence) && !INFERENCE_CUE.test(sentence);
    if (!rule && !declared && !cue) continue;
    if (!rule && INFERENCE_CUE.test(sentence)) continue;

    const category = rule?.category ?? inferCategory(sentence);
    const subject = rule?.subject ?? derivedSubject(sentence, category);
    const explicit = declared || cue;
    out.push({
      content: sentence,
      category,
      subject,
      tags: inferTags(sentence, category),
      origin: explicit ? 'explicit' : 'inferred',
      confidence: explicit ? 0.9 : 0.55,
      source: { kind: 'user', note: 'deterministic extraction', evidence: rawSentence },
      rationale: cue
        ? 'The user asked Mnemo to remember this sentence, so it is stored as a direct request.'
        : explicit
          ? 'First-person statement with no speculation cue. Stored as a direct user statement.'
          : 'Text matched a keyword rule but has no first-person cue, so it is stored as an inference.',
    });
  }
  return out;
}

/** Subject for a statement that matched no keyword rule, e.g. general:preparing-gate. */
function derivedSubject(sentence: string, category: MemoryCategory): string {
  const tokens = tokenize(sentence).filter((t) => t.length > 2).slice(0, 2);
  return `${category}:${tokens.join('-') || 'unsorted'}`;
}

export function buildInputFromCandidate(candidate: ExtractedCandidate, actorId?: string): NewMemoryInput {
  return {
    content: candidate.content,
    category: candidate.category,
    subject: candidate.subject,
    tags: candidate.tags,
    origin: candidate.origin,
    confidence: clamp(candidate.confidence, 0.05, 0.99),
    source: candidate.source,
    rationale: candidate.rationale,
    actorId,
  };
}

/** Parse relative expiry cues such as "for now" or "this week". */
export function inferExpiry(content: string, at = nowIso()): string | null {
  const base = Date.parse(at);
  const day = 86_400_000;
  const lower = content.toLowerCase();
  if (/\b(today|tonight)\b/.test(lower)) return new Date(base + day).toISOString();
  if (/\b(tomorrow)\b/.test(lower)) return new Date(base + 2 * day).toISOString();
  if (/\bthis week\b/.test(lower)) return new Date(base + 7 * day).toISOString();
  if (/\bthis month\b/.test(lower)) return new Date(base + 30 * day).toISOString();
  if (/\b(for now|for a while|temporar|just for)\b/.test(lower)) return new Date(base + 2 * day).toISOString();
  return null;
}
