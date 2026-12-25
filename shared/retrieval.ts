/**
 * Hybrid retrieval scoring.
 *
 * Lexical (IDF weighted) + subject match + recency + confidence + provenance.
 * Filtering by validity and by agent permission happens in the engine, before
 * scoring, so a blocked memory is never scored or returned.
 */

import type { Memory, RetrievalResult } from './types';
import { decay, dice, estimateTokens, iso, parseTime, tokenize } from './utils';
import { resolveVersion } from './temporal';

export interface ScoreContext {
  queryTokens: string[];
  idf: (token: string) => number;
  at: string;
  category?: string;
}

/**
 * Small synonym table for known subjects.
 *
 * "Where do I live?" must reach a memory that says "I moved to Mumbai."
 * These are hand-written aliases, not embeddings. They apply only to the
 * subject key, so the content still has to match the query.
 */
export const SUBJECT_ALIASES: Record<string, string> = {
  'user.location': 'location live city address moved hometown reside',
  'user.temporary_location': 'location city temporary visiting staying trip',
  'user.name': 'name called identity',
  'user.answer_style': 'answer style response format explanation detail',
  'user.study_focus': 'study exam course subject revision syllabus learning',
  'user.exam_preparation': 'exam preparation gate jee neet upsc test study',
  'user.career_goal': 'career job interview internship application role',
  'user.project': 'project build hackathon prototype',
  'user.health': 'health medical medicine allergy doctor',
  'user.tool_preference': 'tool editor language framework python typescript',
  'user.occupation': 'job work profession role',
  'user.diet': 'food diet vegetarian coffee tea',
  'user.strength': 'strength strong comfortable confident understand know skill learning',
};

export function subjectTokens(subject: string): string[] {
  const extra = subject.startsWith('learning.topic.')
    ? 'learning topic progress study'
    : SUBJECT_ALIASES[subject] ?? '';
  return tokenize(`${subject.replace(/[._]/g, ' ')} ${extra}`);
}

export function scoreMemory(memory: Memory, ctx: ScoreContext): RetrievalResult | null {
  const aliases = SUBJECT_ALIASES[memory.subject] ?? '';
  const tokens = tokenize(`${memory.content} ${memory.tags.join(' ')} ${memory.subject.replace(/[._]/g, ' ')} ${aliases}`);
  const tokenSet = new Set(tokens);
  const matched = ctx.queryTokens.filter((t) => tokenSet.has(t));
  const queryWeight = ctx.queryTokens.reduce((sum, t) => sum + ctx.idf(t), 0) || 1;
  const matchedWeight = matched.reduce((sum, t) => sum + ctx.idf(t), 0);
  const lexical = Math.min(1, matchedWeight / queryWeight);

  const subjectDice = dice(ctx.queryTokens, subjectTokens(memory.subject));
  const ageMs = Date.now() - (parseTime(memory.updatedAt) ?? Date.now());
  const recency = decay(Math.max(0, ageMs), 90 * 86_400_000);
  const provenance = memory.origin === 'explicit' ? 1 : 0.55;
  const categoryMatch = ctx.category && ctx.category === memory.category ? 1 : 0;

  const reasons: string[] = [];
  if (matched.length > 0) reasons.push(`matched ${matched.length}/${ctx.queryTokens.length} query terms`);
  if (subjectDice > 0.25) reasons.push('subject match');
  if (recency > 0.8) reasons.push('recently updated');
  reasons.push(memory.origin === 'explicit' ? 'direct user statement' : 'AI inference');
  if (categoryMatch) reasons.push('category filter match');

  const score =
    lexical * 0.5 +
    subjectDice * 0.15 +
    recency * 0.1 +
    memory.confidence * 0.12 +
    provenance * 0.08 +
    categoryMatch * 0.05;

  if (lexical === 0 && subjectDice < 0.2) return null;

  return {
    memory,
    score: Math.round(score * 1000) / 1000,
    matchedVersion: resolveVersion(memory, ctx.at),
    reasons,
  };
}

export function rankMemories(memories: Memory[], ctx: ScoreContext, limit: number): RetrievalResult[] {
  return memories
    .map((m) => scoreMemory(m, ctx))
    .filter((r): r is RetrievalResult => r !== null)
    .sort((a, b) => b.score - a.score || Date.parse(b.memory.updatedAt) - Date.parse(a.memory.updatedAt))
    .slice(0, limit);
}

export function tokensFor(results: RetrievalResult[]): number {
  return results.reduce((sum, r) => sum + estimateTokens(r.memory.content), 0);
}

/** Cache bucket: one hour. Long enough to matter, short enough to stay honest. */
export function cacheKey(agentId: string, query: string, category: string | undefined, at: string): string {
  const bucket = Math.floor((Date.parse(at) || Date.now()) / 3_600_000);
  return `${agentId}|${category ?? '-'}|${query.toLowerCase().trim()}|${bucket}`;
}

export function nextHour(): string {
  return iso(3_600_000);
}
