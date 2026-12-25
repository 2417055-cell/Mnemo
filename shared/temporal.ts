/**
 * Temporal memory: which version of a memory is true at a given moment.
 */

import type { Memory, MemoryVersion } from './types';
import { parseTime } from './utils';

export function versionValidAt(version: MemoryVersion, at: string): boolean {
  const t = parseTime(at) ?? Date.now();
  const from = parseTime(version.effectiveFrom) ?? 0;
  const until = parseTime(version.effectiveUntil);
  return t >= from && (until === null || t < until);
}

export type TemporalState = 'current' | 'historical' | 'future' | 'expired';

export function memoryStateAt(memory: Memory, at: string): TemporalState {
  const t = parseTime(at) ?? Date.now();
  if (memory.expiresAt) {
    const exp = parseTime(memory.expiresAt);
    if (exp !== null && t >= exp) return 'expired';
  }
  const from = parseTime(memory.effectiveFrom) ?? 0;
  if (t < from) return 'future';
  if (memory.status === 'active') return 'current';
  if (memory.status === 'superseded') {
    const until = parseTime(memory.effectiveUntil);
    if (until !== null && t < until) return 'historical';
    return 'historical';
  }
  if (memory.status === 'expired') return 'expired';
  return 'historical';
}

/** True when the memory should answer a question asked at `at`. */
export function isValidNow(memory: Memory, at: string): boolean {
  if (memory.status !== 'active') return false;
  return memoryStateAt(memory, at) === 'current';
}

/** The version that covers `at`, else the latest version. */
export function resolveVersion(memory: Memory, at: string): MemoryVersion {
  const covered = memory.versions.filter((v) => versionValidAt(v, at));
  if (covered.length > 0) return covered[covered.length - 1];
  return memory.versions[memory.versions.length - 1];
}

export function buildTimeline(memories: Memory[]): {
  subject: string;
  entries: { memoryId: string; content: string; from: string; until: string | null; status: string }[];
}[] {
  const bySubject = new Map<string, Memory[]>();
  for (const memory of memories) {
    const list = bySubject.get(memory.subject) ?? [];
    list.push(memory);
    bySubject.set(memory.subject, list);
  }
  return [...bySubject.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([subject, list]) => ({
      subject,
      entries: list
        .sort((a, b) => Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom))
        .map((m) => ({
          memoryId: m.id,
          content: m.content,
          from: m.effectiveFrom,
          until: m.effectiveUntil,
          status: m.status,
        })),
    }));
}
