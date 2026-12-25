/**
 * Contradiction detective.
 *
 * Given an incoming statement and an existing memory about the same subject,
 * decide what kind of change it is and whether a human must confirm it.
 * The engine never overwrites a protected memory without a confirmation.
 */

import type { ConflictType, Memory, Origin, MemoryCategory } from './types';
import { PROTECTED_CATEGORIES } from './types';
import { dice, tokenize } from './utils';

export interface IncomingFact {
  content: string;
  category: MemoryCategory;
  subject: string;
  origin: Origin;
  confidence: number;
}

export interface ChangeAnalysis {
  type: ConflictType;
  reason: string;
  similarity: number;
  requiresConfirmation: boolean;
}

const CUE = {
  temporary: /\b(today|tonight|this week|this weekend|this month|for now|temporarily|just for|only for|right now)\b/i,
  preference: /\b(from now on|going forward|starting (today|now)|i prefer|i'?d prefer|i like|i want|i hate|always|never)\b/i,
  correction: /\b(actually|no longer|not anymore|instead|i'?ve moved|i moved|changed|correction|wrong|mistake|update[d]?)\b/i,
  inference: /\b(maybe|probably|seems|likely|perhaps|i guess)\b/i,
};

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/g, '').trim();
}

/**
 * Compare one incoming fact with one existing memory.
 */
export function analyzeChange(existing: Memory, incoming: IncomingFact): ChangeAnalysis {
  const oldTokens = tokenize(existing.content);
  const newTokens = tokenize(incoming.content);
  const similarity = dice(oldTokens, newTokens);
  const sameSubject = existing.subject === incoming.subject;

  if (!sameSubject && similarity < 0.6) {
    return {
      type: 'none',
      reason: 'Different subject and low text overlap.',
      similarity,
      requiresConfirmation: false,
    };
  }

  if (normalize(existing.content) === normalize(incoming.content)) {
    return {
      type: 'duplicate',
      reason: 'Same subject and same wording. Merged instead of duplicated.',
      similarity,
      requiresConfirmation: false,
    };
  }

  const cueCorrection = CUE.correction.test(incoming.content);

  // Near-identical wording about the same subject is the same fact, unless the
  // user signals a correction. This keeps the store free of duplicates.
  if (similarity >= 0.72 && !cueCorrection) {
    return {
      type: 'duplicate',
      reason: 'Same subject with near-identical wording.',
      similarity,
      requiresConfirmation: false,
    };
  }

  // Two different facts can share a broad subject (for example two study
  // topics). Without a correction cue, low overlap means a new fact, not an
  // overwrite.
  if (!cueCorrection && !CUE.temporary.test(incoming.content) && similarity < 0.12) {
    return {
      type: 'none',
      reason: 'Same broad subject but almost no shared wording and no correction cue.',
      similarity,
      requiresConfirmation: false,
    };
  }

  const superset = newTokens.length > oldTokens.length && oldTokens.every((t) => newTokens.includes(t));
  const isPreference = existing.category === 'preference' || incoming.category === 'preference';
  const cueTemporary = CUE.temporary.test(incoming.content);
  const cuePreference = CUE.preference.test(incoming.content);

  let type: ConflictType;
  let reason: string;

  if (cueTemporary) {
    type = 'temporary_exception';
    reason = 'The statement marks a temporary state, so the standing memory stays valid.';
  } else if (cuePreference && (isPreference || sameSubject)) {
    type = 'preference_change';
    reason = 'A durability cue ("from now on") changes a standing preference.';
  } else if (superset && sameSubject) {
    type = 'refinement';
    reason = 'The new statement adds detail to the existing memory.';
  } else if (isPreference) {
    type = 'preference_change';
    reason = 'A preference changed. Preferences need explicit confirmation.';
  } else {
    type = 'correction';
    reason = 'The new statement reports a changed fact for the same subject.';
  }

  // A model guess must never overwrite a fact the user stated directly.
  const inferredOverExplicit = incoming.origin === 'inferred' && existing.origin === 'explicit';
  const protectedCategory = PROTECTED_CATEGORIES.includes(existing.category) || PROTECTED_CATEGORIES.includes(incoming.category);
  const requiresConfirmation = protectedCategory || type === 'preference_change' || inferredOverExplicit;

  const reasons = [reason];
  if (protectedCategory) reasons.push('Category is protected, so a human must confirm.');
  if (inferredOverExplicit) reasons.push('An AI inference cannot replace a direct user statement without approval.');

  return { type, reason: reasons.join(' '), similarity, requiresConfirmation };
}

/** Detect redundant memories inside one set (same subject, near-identical text). */
export function findRedundantPairs(memories: Memory[], threshold = 0.85): { keep: Memory; drop: Memory; similarity: number }[] {
  const pairs: { keep: Memory; drop: Memory; similarity: number }[] = [];
  const sorted = [...memories].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const a = sorted[i];
      const b = sorted[j];
      if (a.subject !== b.subject) continue;
      const similarity = dice(tokenize(a.content), tokenize(b.content));
      if (similarity >= threshold) pairs.push({ keep: a, drop: b, similarity });
    }
  }
  return pairs;
}
