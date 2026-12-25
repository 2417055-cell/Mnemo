/**
 * Learning Memory Mode.
 *
 * Learning facts are ordinary Mnemo memories. There is no second store:
 *   - a goal is `user.exam_preparation` (category study);
 *   - an explanation preference is `user.answer_style` (category preference);
 *   - a strength is `user.strength`;
 *   - a topic is `learning.topic.<slug>` with a status tag:
 *       completed, struggling or pending.
 *
 * The profile is derived on demand from the memories the acting agent is
 * allowed to read, so the Context Firewall and the temporal state still apply.
 * Nothing here calls a model, and nothing here invents a learning fact.
 */

import type { Memory } from './types';
import { nowIso } from './utils';

export type LearningStatus = 'completed' | 'struggling' | 'pending';

export const LEARNING_STATUSES: LearningStatus[] = ['completed', 'struggling', 'pending'];

export const TOPIC_PREFIX = 'learning.topic.';

export interface LearningItem {
  subject: string;
  content: string;
  memoryId: string;
  confidence: number;
  updatedAt: string;
}

export interface LearningTopic extends LearningItem {
  topic: string;
  status: LearningStatus;
  versions: number;
}

export interface LearningProfile {
  goals: LearningItem[];
  preferences: LearningItem[];
  strengths: LearningItem[];
  weaknesses: LearningItem[];
  topics: LearningTopic[];
  completed: LearningTopic[];
  pending: LearningTopic[];
  struggling: LearningTopic[];
  /** True when at least one learning memory was allowed. */
  hasData: boolean;
  /** Learning memories that exist but were blocked by the Context Firewall. */
  blockedCount: number;
}

/** Subjects that this mode understands. */
export const LEARNING_SUBJECTS = ['user.exam_preparation', 'user.answer_style', 'user.strength', 'user.study_focus'];

export function isLearningSubject(subject: string): boolean {
  return subject.startsWith(TOPIC_PREFIX) || LEARNING_SUBJECTS.includes(subject);
}

/** True for any memory that contributes to the learning profile. */
export function isLearningMemory(memory: Memory): boolean {
  if (memory.tags.includes('learning') || memory.tags.includes('exam')) return true;
  return isLearningSubject(memory.subject);
}

export function learningStatusOf(memory: Memory): LearningStatus {
  for (const status of LEARNING_STATUSES) {
    if (memory.tags.includes(status)) return status;
  }
  return 'pending';
}

export function topicSubjectFromSlug(slug: string): string {
  return `${TOPIC_PREFIX}${slug}`;
}

export function topicSlug(subject: string): string {
  return subject.startsWith(TOPIC_PREFIX) ? subject.slice(TOPIC_PREFIX.length) : subject;
}

export function topicLabel(subject: string): string {
  return topicSlug(subject).replace(/-/g, ' ');
}

function toItem(memory: Memory, subject = memory.subject): LearningItem {
  return {
    subject,
    content: memory.content,
    memoryId: memory.id,
    confidence: memory.confidence,
    updatedAt: memory.updatedAt,
  };
}

/**
 * Build the profile from memories that the caller already filtered for
 * permission and temporal validity. Only active memories are used.
 */
export function buildLearningProfile(memories: Memory[], _at = nowIso()): LearningProfile {
  const active = memories.filter((m) => m.status === 'active' && isLearningMemory(m));

  const goals = active.filter((m) => m.subject === 'user.exam_preparation');
  const preferences = active.filter((m) => m.subject === 'user.answer_style');
  const strengths = active.filter((m) => m.subject === 'user.strength');

  // Latest active memory per topic subject wins. Older statements stay in the
  // store as versions, so history is not lost.
  const latestByTopic = new Map<string, Memory>();
  for (const memory of active.filter((m) => m.subject.startsWith(TOPIC_PREFIX))) {
    const current = latestByTopic.get(memory.subject);
    if (!current || Date.parse(memory.updatedAt) >= Date.parse(current.updatedAt)) {
      latestByTopic.set(memory.subject, memory);
    }
  }

  const topics: LearningTopic[] = [...latestByTopic.values()]
    .map((memory) => ({
      ...toItem(memory),
      topic: topicLabel(memory.subject),
      status: learningStatusOf(memory),
      versions: memory.versions.length,
    }))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  const byStatus = (status: LearningStatus) => topics.filter((t) => t.status === status);

  const profile: LearningProfile = {
    goals: goals.map((m) => toItem(m)),
    preferences: preferences.map((m) => toItem(m)),
    strengths: strengths.map((m) => toItem(m)),
    weaknesses: byStatus('struggling'),
    topics,
    completed: byStatus('completed'),
    pending: byStatus('pending'),
    struggling: byStatus('struggling'),
    hasData: active.length > 0,
    blockedCount: 0,
  };
  return profile;
}

/** Short, factual summary. Used for the model prompt and for the UI. */
export function formatLearningContext(profile: LearningProfile): string {
  const lines: string[] = [];
  for (const goal of profile.goals) lines.push(`Goal: ${goal.content}`);
  for (const preference of profile.preferences) lines.push(`Explanation preference: ${preference.content}`);
  for (const strength of profile.strengths) lines.push(`Strength: ${strength.content}`);
  for (const topic of profile.completed) lines.push(`Completed topic (${topic.confidence.toFixed(2)}): ${topic.topic}`);
  for (const topic of profile.pending) lines.push(`Pending topic: ${topic.topic}`);
  for (const topic of profile.struggling) lines.push(`Difficult topic: ${topic.topic} — ${topic.content}`);
  if (profile.blockedCount > 0) {
    lines.push(`${profile.blockedCount} learning memory(ies) were blocked by the Context Firewall.`);
  }
  return lines.join('\n');
}

/**
 * Deterministic learning answer.
 *
 * It adapts the shape of the reply from memory: goal, preference, known
 * strengths and difficult topics. It cannot write concept knowledge, and it
 * says so instead of inventing an explanation.
 */
export function adaptLearningRecall(
  question: string,
  memories: Memory[],
  profile: LearningProfile,
  blockedCount: number,
  recall: (query: string, memories: Memory[], blockedCount: number) => string,
): string {
  const parts: string[] = [];
  const focus = [
    ...profile.goals.map((g) => `goal: ${g.content}`),
    ...profile.strengths.map((s) => `strength: ${s.content}`),
    ...profile.struggling.map((t) => `difficult topic: ${t.topic}`),
    ...profile.completed.map((t) => `completed topic: ${t.topic}`),
  ];
  if (focus.length > 0) {
    parts.push(`Learning context I am using:\n${focus.map((line) => `• ${line}`).join('\n')}`);
  }

  const preference = profile.preferences[0];
  parts.push(
    preference
      ? `You asked for this explanation style: ${preference.content}`
      : 'You have not told me an explanation preference yet.',
  );

  parts.push(recall(question, memories, blockedCount));

  parts.push(
    'This reply is deterministic and came from memory only. I cannot write a concept explanation without a model key, and I will not invent one.',
  );
  return parts.join('\n\n');
}
