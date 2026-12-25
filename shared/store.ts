/**
 * Memory store with explicit storage layers.
 *
 * Deletion has to be provable, so every derived layer is a real structure here:
 *  1. memory table   - the records themselves
 *  2. search index   - token -> memory ids
 *  3. summary store  - short derived summaries
 *  4. retrieval cache- result id lists per query bucket
 *  5. audit log      - access records (ids and query text)
 * The engine checks each layer after a delete and reports what it finds.
 */

import type { EngineState, Memory } from './types';
import { SCHEMA_VERSION } from './types';
import { hash64, id, nowIso, tokenize } from './utils';
import { SUBJECT_ALIASES } from './retrieval';

export interface CacheEntry {
  ids: string[];
  at: number;
  agentId: string;
}

export class MnemoStore {
  state: EngineState;
  readonly index = new Map<string, Set<string>>();
  readonly summaries = new Map<string, string>();
  readonly cache = new Map<string, CacheEntry>();
  private listeners = new Set<() => void>();

  constructor(state: EngineState) {
    this.state = state;
    this.rebuildDerivedLayers();
  }

  static empty(instanceId = id('inst')): MnemoStore {
    return new MnemoStore({
      meta: { instanceId, createdAt: nowIso(), schemaVersion: SCHEMA_VERSION },
      memories: [],
      agents: [],
      accessLogs: [],
      decisions: [],
      receipts: [],
      permissionRequests: [],
      conversations: [],
    });
  }

  static fromJSON(raw: unknown): MnemoStore {
    const state = raw as EngineState;
    if (!state || !Array.isArray(state.memories) || !Array.isArray(state.agents)) {
      throw new Error('Stored state is not a valid Mnemo database.');
    }
    // Schema migration: older files have no conversation log.
    state.accessLogs ??= [];
    state.decisions ??= [];
    state.receipts ??= [];
    state.permissionRequests ??= [];
    state.conversations ??= [];
    state.meta = { ...state.meta, schemaVersion: SCHEMA_VERSION };
    return new MnemoStore(state);
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(): void {
    for (const fn of this.listeners) fn();
  }

  serialize(): EngineState {
    return this.state;
  }

  rebuildDerivedLayers(): void {
    this.index.clear();
    this.summaries.clear();
    for (const memory of this.state.memories) this.indexMemory(memory);
  }

  indexMemory(memory: Memory): void {
    const text = `${memory.content} ${memory.subject.replace(/[._]/g, ' ')} ${memory.tags.join(' ')} ${SUBJECT_ALIASES[memory.subject] ?? ''}`;
    const tokens = tokenize(text);
    for (const token of tokens) {
      const set = this.index.get(token) ?? new Set<string>();
      set.add(memory.id);
      this.index.set(token, set);
    }
    this.summaries.set(memory.id, memory.content.length > 90 ? `${memory.content.slice(0, 87)}...` : memory.content);
    this.cache.set(`memory:${memory.id}`, { ids: [memory.id], at: Date.now(), agentId: 'system' });
  }

  deindexMemory(memoryId: string): void {
    for (const [token, set] of this.index) {
      set.delete(memoryId);
      if (set.size === 0) this.index.delete(token);
    }
    this.summaries.delete(memoryId);
    this.cache.delete(`memory:${memoryId}`);
    this.purgeCacheFor(memoryId);
  }

  add(memory: Memory): void {
    const existing = this.state.memories.findIndex((m) => m.id === memory.id);
    if (existing >= 0) this.state.memories[existing] = memory;
    else this.state.memories.push(memory);
    this.deindexMemory(memory.id);
    this.indexMemory(memory);
    this.notify();
  }

  get(memoryId: string): Memory | undefined {
    return this.state.memories.find((m) => m.id === memoryId);
  }

  conversation(conversationId: string) {
    return this.state.conversations.find((c) => c.id === conversationId);
  }

  saveConversation(conversation: import('./types').Conversation): void {
    const index = this.state.conversations.findIndex((c) => c.id === conversation.id);
    if (index >= 0) this.state.conversations[index] = conversation;
    else this.state.conversations.push(conversation);
    this.notify();
  }

  removeConversation(conversationId: string): boolean {
    const index = this.state.conversations.findIndex((c) => c.id === conversationId);
    if (index < 0) return false;
    this.state.conversations.splice(index, 1);
    this.notify();
    return true;
  }

  all(): Memory[] {
    return this.state.memories;
  }

  remove(memoryId: string): Memory | null {
    const index = this.state.memories.findIndex((m) => m.id === memoryId);
    if (index < 0) return null;
    const [removed] = this.state.memories.splice(index, 1);
    this.deindexMemory(memoryId);
    this.notify();
    return removed;
  }

  purgeCacheFor(memoryId: string): number {
    let purged = 0;
    for (const [key, entry] of this.cache) {
      if (entry.ids.includes(memoryId)) {
        this.cache.delete(key);
        purged += 1;
      }
    }
    return purged;
  }

  cacheGet(key: string): CacheEntry | undefined {
    const entry = this.cache.get(key);
    if (entry && Date.now() - entry.at > 3_600_000) {
      this.cache.delete(key);
      return undefined;
    }
    return entry;
  }

  cacheSet(key: string, entry: CacheEntry): void {
    this.cache.set(key, entry);
  }

  /** IDF over the live index. */
  idf(token: string): number {
    const df = this.index.get(token)?.size ?? 0;
    const n = Math.max(1, this.state.memories.length);
    return Math.log(1 + n / (1 + df));
  }

  /** Candidates that contain at least one query token. */
  candidatesFor(tokens: string[]): Map<string, number> {
    const scores = new Map<string, number>();
    for (const token of tokens) {
      const set = this.index.get(token);
      if (!set) continue;
      for (const memoryId of set) scores.set(memoryId, (scores.get(memoryId) ?? 0) + 1);
    }
    return scores;
  }

  /** Layer-by-layer scan for a deleted memory's content, without storing it. */
  scanLayers(memoryId: string, content: string, _subject: string): {
    layer: string;
    present: boolean;
    matches: number;
    note: string;
  }[] {
    // Exact-content scan. A token scan would flag unrelated memories that
    // share a common word ("location", "live"), which makes a receipt claim
    // residue that is not there. Truncated copies are covered by the summary
    // and cache layers, which are tracked by memory id.
    const needle = content.toLowerCase().replace(/\s+/g, ' ').trim();
    const textHits = (value: string): number => {
      const haystack = value.toLowerCase().replace(/\s+/g, ' ');
      return haystack.includes(needle) ? 1 : 0;
    };

    const memoryHits = this.state.memories.filter((m) => m.id === memoryId).length;

    let indexHits = 0;
    for (const [, set] of this.index) if (set.has(memoryId)) indexHits += 1;

    const summaryHit = this.summaries.has(memoryId) ? 1 : 0;

    let cacheHits = 0;
    for (const [, entry] of this.cache) if (entry.ids.includes(memoryId)) cacheHits += 1;

    const permissionHits = this.state.permissionRequests.filter((r) => r.memoryId === memoryId).length;
    const stateHits = textHits(
      JSON.stringify({ memories: this.state.memories, permissionRequests: this.state.permissionRequests }),
    );
    const logTextHits = textHits(JSON.stringify(this.state.accessLogs));
    // Chat history is a real copy surface, so scan it for the exact content.
    const conversationHits = this.state.conversations.filter((c) =>
      JSON.stringify(c).toLowerCase().includes(content.toLowerCase()),
    ).length;

    return [
      { layer: 'memory_table', present: memoryHits > 0, matches: memoryHits, note: 'Primary memory records.' },
      { layer: 'search_index', present: indexHits > 0, matches: indexHits, note: 'Token index used by retrieval.' },
      { layer: 'summary_store', present: summaryHit > 0, matches: summaryHit, note: 'Derived short summaries.' },
      { layer: 'retrieval_cache', present: cacheHits > 0, matches: cacheHits, note: 'Cached result sets.' },
      { layer: 'access_log', present: logTextHits > 0, matches: logTextHits, note: 'Audit text that could quote the content.' },
      { layer: 'permission_requests', present: permissionHits > 0, matches: permissionHits, note: 'Open permission requests.' },
      { layer: 'conversation_log', present: conversationHits > 0, matches: conversationHits, note: 'Chat turns that could quote the content.' },
      { layer: 'derived_state', present: stateHits > 0, matches: stateHits, note: 'Full scan of the serialized state.' },
    ];
  }
}

/** Content hash for deletion receipts. No content is kept with the hash. */
export function memoryContentHash(content: string): string {
  return hash64(content);
}
