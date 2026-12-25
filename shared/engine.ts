/**
 * Mnemo memory orchestrator.
 *
 * It coordinates seven functional agents:
 *  acquisition, classification, retrieval, conflict resolution, governance,
 *  forgetting, evaluation.
 * Each one is a real code path here, not a label.
 */

import type {
  Agent,
  AgentPermissions,
  AgentRole,
  ConflictInfo,
  DeletionReceipt,
  Decision,
  EngineState,
  Memory,
  MemoryCategory,
  MemoryVersion,
  NewMemoryInput,
  PermissionRequest,
  RetrievalResponse,
} from './types';
import { MEMORY_CATEGORIES, SCHEMA_VERSION } from './types';
import { MnemoStore, memoryContentHash } from './store';
import { inferCategory, inferExpiry, inferSubject, inferTags } from './classify';
import { analyzeChange, findRedundantPairs, type IncomingFact } from './contradiction';
import { memoryStateAt, resolveVersion } from './temporal';
import { cacheKey, rankMemories, tokensFor } from './retrieval';
import { buildLearningProfile, isLearningMemory, type LearningProfile } from './learning';
import {
  clamp,
  DAY,
  estimateTokens,
  hash64,
  id,
  iso,
  jaccard,
  nowIso,
  parseTime,
  tokenize,
} from './utils';

export class MnemoValidationError extends Error {
  issues: string[];
  constructor(issues: string[]) {
    super(issues.join(' '));
    this.issues = issues;
    this.name = 'MnemoValidationError';
  }
}

export interface AddOutcome {
  status: 'created' | 'superseded' | 'duplicate' | 'pending_confirmation' | 'refused';
  memory: Memory | null;
  conflict: ConflictInfo | null;
  message: string;
}

export interface RetrieveOptions {
  query: string;
  agentId: string;
  at?: string;
  limit?: number;
  category?: MemoryCategory;
}

export interface ForgetOptions {
  reason?: string;
  actorId?: string;
}

export interface LifecyclePreview {
  expired: { memory: Memory; reason: string }[];
  expiringSoon: { memory: Memory; reason: string }[];
  stale: { memory: Memory; reason: string }[];
  redundant: { keep: string; drop: Memory; similarity: number; reason: string }[];
  historical: { memory: Memory; reason: string }[];
}

export class MnemoEngine {
  store: MnemoStore;

  constructor(store: MnemoStore) {
    this.store = store;
  }

  get state(): EngineState {
    return this.store.state;
  }

  // ---------------------------------------------------------------- governance

  getAgent(agentId: string): Agent | undefined {
    return this.state.agents.find((a) => a.id === agentId);
  }

  authenticate(agentId: string): Agent {
    const agent = this.getAgent(agentId);
    if (!agent) throw new MnemoValidationError([`Unknown agent: ${agentId}`]);
    return agent;
  }

  /** Governance agent: single source of truth for access decisions. */
  canAccess(memory: Memory, agent: Agent | undefined): { allowed: boolean; reason: string } {
    if (!agent) return { allowed: false, reason: 'Unknown agent.' };
    if (agent.suspended) return { allowed: false, reason: 'Agent is suspended.' };
    if (agent.role === 'owner') return { allowed: true, reason: 'Owner has full access.' };
    if (memory.allowedAgents !== 'inherit' && !memory.allowedAgents.includes(agent.id)) {
      return { allowed: false, reason: 'Memory has an explicit access list that excludes this agent.' };
    }
    if (agent.permissions.deniedCategories.includes(memory.category)) {
      return { allowed: false, reason: `Category "${memory.category}" is denied for this agent.` };
    }
    if (agent.permissions.allowExplicitOnly && memory.origin === 'inferred') {
      return { allowed: false, reason: 'Agent may only read direct user statements.' };
    }
    if (agent.permissions.categories !== 'all' && !agent.permissions.categories.includes(memory.category)) {
      return { allowed: false, reason: `Category "${memory.category}" is not granted.` };
    }
    return { allowed: true, reason: `Category "${memory.category}" is granted.` };
  }

  logAccess(entry: {
    agentId: string;
    memoryId: string | null;
    action: Decision['type'] | 'read' | 'write' | 'forget' | 'grant' | 'request' | 'deny';
    allowed: boolean;
    reason: string;
    query?: string | null;
    at?: string;
  }): void {
    const action = (['read', 'write', 'forget', 'grant', 'request', 'deny'] as const).includes(
      entry.action as 'read',
    )
      ? (entry.action as 'read' | 'write' | 'forget' | 'grant' | 'request' | 'deny')
      : 'read';
    this.state.accessLogs.push({
      id: id('log'),
      agentId: entry.agentId,
      memoryId: entry.memoryId,
      action,
      allowed: entry.allowed,
      reason: entry.reason,
      query: entry.query ?? null,
      at: entry.at ?? nowIso(),
    });
  }

  recordDecision(decision: Omit<Decision, 'id' | 'at'> & { at?: string }): Decision {
    const entry: Decision = { id: id('dec'), at: decision.at ?? nowIso(), ...decision };
    this.state.decisions.push(entry);
    this.store.notify();
    return entry;
  }

  /** Create the four specialist agents plus the owner identity. */
  seedAgents(): Agent[] {
    if (this.state.agents.length > 0) return this.state.agents;
    const at = nowIso();
    const base = { createdAt: at, suspended: false };
    const agents: Agent[] = [
      {
        ...base,
        id: 'owner',
        name: 'You (owner)',
        role: 'owner',
        description: 'Full control over memory, permissions and deletion.',
        permissions: { categories: 'all', deniedCategories: [], allowExplicitOnly: false },
      },
      {
        ...base,
        id: 'agent.assistant',
        name: 'Personal Assistant',
        role: 'personal_assistant',
        description: 'Daily planning and preferences. No access to health records.',
        permissions: {
          categories: ['identity', 'preference', 'location', 'general'],
          deniedCategories: ['health'],
          allowExplicitOnly: false,
        },
      },
      {
        ...base,
        id: 'agent.study',
        name: 'Study Agent',
        role: 'study',
        description: 'Courses, exams and revision. Reads study facts only.',
        permissions: { categories: ['study', 'general'], deniedCategories: [], allowExplicitOnly: false },
      },
      {
        ...base,
        id: 'agent.career',
        name: 'Career Agent',
        role: 'career',
        description: 'Applications, interviews and goals.',
        permissions: { categories: ['career', 'project', 'general'], deniedCategories: [], allowExplicitOnly: false },
      },
      {
        ...base,
        id: 'agent.research',
        name: 'General Research Agent',
        role: 'research',
        description: 'Wide but shallow access. Cannot read inferred memories or health data.',
        permissions: {
          categories: ['general', 'project', 'study', 'location'],
          deniedCategories: ['health', 'identity'],
          allowExplicitOnly: true,
        },
      },
    ];
    this.state.agents.push(...agents);
    return agents;
  }

  /** Permission changes always need an explicit approval flag. */
  setAgentPermissions(
    agentId: string,
    patch: Partial<AgentPermissions>,
    opts: { actorId: string; approved: boolean },
  ): Agent {
    if (!opts.approved) {
      throw new MnemoValidationError(['A permission change needs explicit approval.']);
    }
    const agent = this.authenticate(agentId);
    if (agent.role === 'owner') throw new MnemoValidationError(['Owner permissions cannot be changed.']);
    if (patch.categories && patch.categories !== 'all') {
      if (!Array.isArray(patch.categories)) {
        throw new MnemoValidationError(['categories must be an array or "all".']);
      }
      const bad = patch.categories.filter((c) => !MEMORY_CATEGORIES.includes(c));
      if (bad.length > 0) throw new MnemoValidationError([`Unknown categories: ${bad.join(', ')}`]);
    }
    if (patch.deniedCategories) {
      if (!Array.isArray(patch.deniedCategories)) {
        throw new MnemoValidationError(['deniedCategories must be an array.']);
      }
      const bad = patch.deniedCategories.filter((c) => !MEMORY_CATEGORIES.includes(c));
      if (bad.length > 0) throw new MnemoValidationError([`Unknown categories: ${bad.join(', ')}`]);
    }
    if (patch.allowExplicitOnly !== undefined && typeof patch.allowExplicitOnly !== 'boolean') {
      throw new MnemoValidationError(['allowExplicitOnly must be a boolean.']);
    }
    agent.permissions = { ...agent.permissions, ...patch };
    this.recordDecision({
      actorId: opts.actorId,
      type: 'grant',
      memoryId: null,
      summary: `Permissions for ${agent.name} set to ${JSON.stringify(agent.permissions)}.`,
    });
    this.logAccess({
      agentId: agent.id,
      memoryId: null,
      action: 'grant',
      allowed: true,
      reason: 'Permission update approved by owner.',
    });
    return agent;
  }

  requestPermission(input: {
    agentId: string;
    category?: MemoryCategory | null;
    memoryId?: string | null;
    reason: string;
  }): PermissionRequest {
    this.authenticate(input.agentId);
    const request: PermissionRequest = {
      id: id('perm'),
      agentId: input.agentId,
      requestedBy: input.agentId,
      category: input.category ?? null,
      memoryId: input.memoryId ?? null,
      reason: input.reason,
      status: 'pending',
      createdAt: nowIso(),
      decidedAt: null,
      decidedBy: null,
    };
    this.state.permissionRequests.push(request);
    this.logAccess({
      agentId: input.agentId,
      memoryId: input.memoryId ?? null,
      action: 'request',
      allowed: false,
      reason: `Permission requested: ${input.reason}`,
    });
    this.store.notify();
    return request;
  }

  decidePermissionRequest(requestId: string, approve: boolean, actorId = 'owner'): PermissionRequest {
    const request = this.state.permissionRequests.find((r) => r.id === requestId);
    if (!request) throw new MnemoValidationError([`Unknown permission request: ${requestId}`]);
    if (request.status !== 'pending') throw new MnemoValidationError(['Request already decided.']);
    request.status = approve ? 'approved' : 'rejected';
    request.decidedAt = nowIso();
    request.decidedBy = actorId;

    if (approve) {
      const agent = this.authenticate(request.agentId);
      if (request.category) {
        const current = agent.permissions.categories;
        agent.permissions.categories =
          current === 'all' ? 'all' : [...new Set([...current, request.category])];
        agent.permissions.deniedCategories = agent.permissions.deniedCategories.filter(
          (c) => c !== request.category,
        );
      }
      if (request.memoryId) {
        const memory = this.store.get(request.memoryId);
        if (memory) {
          if (memory.allowedAgents === 'inherit') memory.allowedAgents = [agent.id];
          else if (!memory.allowedAgents.includes(agent.id)) memory.allowedAgents.push(agent.id);
        }
      }
    }

    this.recordDecision({
      actorId,
      type: approve ? 'grant' : 'deny',
      memoryId: request.memoryId,
      summary: `${approve ? 'Approved' : 'Rejected'} permission request ${request.id} from ${request.agentId}.`,
    });
    this.logAccess({
      agentId: request.agentId,
      memoryId: request.memoryId,
      action: approve ? 'grant' : 'deny',
      allowed: approve,
      reason: `Request ${approve ? 'approved' : 'rejected'} by ${actorId}.`,
    });
    return request;
  }

  // -------------------------------------------------------------- acquisition

  validateInput(input: NewMemoryInput): string[] {
    const issues: string[] = [];
    if (!input || typeof input !== 'object') return ['Input must be an object.'];
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (content.length < 3) issues.push('Content must be at least 3 characters.');
    if (content.length > 2000) issues.push('Content must be at most 2000 characters.');
    if (input.category && !MEMORY_CATEGORIES.includes(input.category)) issues.push(`Unknown category: ${input.category}`);
    if (input.confidence !== undefined && (Number.isNaN(input.confidence) || input.confidence < 0 || input.confidence > 1)) {
      issues.push('Confidence must be between 0 and 1.');
    }
    if (input.origin && !['explicit', 'inferred'].includes(input.origin)) issues.push('Origin must be explicit or inferred.');
    if (input.effectiveFrom && parseTime(input.effectiveFrom) === null) issues.push('effectiveFrom is not a valid date.');
    if (input.effectiveUntil && parseTime(input.effectiveUntil) === null) issues.push('effectiveUntil is not a valid date.');
    const from = parseTime(input.effectiveFrom);
    const until = parseTime(input.effectiveUntil ?? null);
    if (from !== null && until !== null && until <= from) issues.push('effectiveUntil must be after effectiveFrom.');
    if (input.expiresAt && parseTime(input.expiresAt) === null) issues.push('expiresAt is not a valid date.');
    if (input.allowedAgents && input.allowedAgents !== 'inherit') {
      for (const agentId of input.allowedAgents) {
        if (!this.getAgent(agentId)) issues.push(`Unknown agent in allowedAgents: ${agentId}`);
      }
    }
    return issues;
  }

  addMemory(input: NewMemoryInput): AddOutcome {
    const issues = this.validateInput(input);
    if (issues.length > 0) throw new MnemoValidationError(issues);

    const at = input.at ?? nowIso();
    const actorId = input.actorId ?? 'owner';
    const content = input.content.trim();
    const category = input.category ?? inferCategory(content);
    const subject = input.subject ?? inferSubject(content, category);
    const origin = input.origin ?? 'explicit';
    const confidence = clamp(input.confidence ?? (origin === 'explicit' ? 0.9 : 0.55), 0.05, 0.99);
    const expiresAt = input.expiresAt ?? inferExpiry(content, at);

    const incoming: IncomingFact = { content, category, subject, origin, confidence };

    // Conflict resolution agent: compare with live memories on the same subject.
    const candidates = this.state.memories.filter(
      (m) => m.subject === subject || (m.category === category && m.status === 'active'),
    );
    const analysed = candidates
      .map((m) => ({ memory: m, analysis: analyzeChange(m, incoming) }))
      .filter((c) => c.analysis.type !== 'none')
      .sort((a, b) => b.analysis.similarity - a.analysis.similarity);
    const best = analysed[0];

    const version: MemoryVersion = {
      version: 1,
      content,
      category,
      confidence,
      origin,
      source: input.source ?? { kind: 'user' },
      rationale: input.rationale ?? 'Stored by the acquisition agent.',
      createdAt: at,
      effectiveFrom: input.effectiveFrom ?? at,
      effectiveUntil: input.effectiveUntil ?? null,
      changeReason: 'created',
    };

    if (best?.analysis.type === 'duplicate') {
      const existing = best.memory;
      const promoted = existing.origin === 'inferred' && origin === 'explicit';
      existing.lastVerifiedAt = at;
      existing.updatedAt = at;
      if (promoted) {
        existing.origin = 'explicit';
        existing.confidence = clamp(Math.max(existing.confidence, confidence), 0, 0.99);
        existing.versions.push({
          ...version,
          version: existing.versions.length + 1,
          changeReason: 'refined',
          rationale: 'A direct user statement confirmed an earlier inference.',
        });
      } else {
        existing.confidence = clamp(Math.max(existing.confidence, confidence), 0, 0.99);
      }
      this.store.add(existing);
      this.recordDecision({
        actorId,
        type: 'merge_duplicate',
        memoryId: existing.id,
        summary: promoted
          ? 'Duplicate statement confirmed an inference and promoted it to a user fact.'
          : 'Duplicate statement merged into the existing memory. Nothing was duplicated.',
      });
      return {
        status: 'duplicate',
        memory: existing,
        conflict: {
          type: 'duplicate',
          targetId: existing.id,
          similarity: best.analysis.similarity,
          reason: best.analysis.reason,
          detectedAt: at,
          requiresConfirmation: false,
        },
        message: promoted ? 'Memory promoted from inference to user fact.' : 'Duplicate merged.',
      };
    }

    const memory: Memory = {
      id: id('mem'),
      subject,
      content,
      category,
      tags: input.tags ?? inferTags(content, category),
      confidence,
      origin,
      source: input.source ?? { kind: 'user' },
      status: 'active',
      createdAt: at,
      updatedAt: at,
      lastVerifiedAt: origin === 'explicit' ? at : null,
      effectiveFrom: version.effectiveFrom,
      effectiveUntil: version.effectiveUntil,
      expiresAt,
      versions: [version],
      relationships: [],
      allowedAgents: input.allowedAgents ?? 'inherit',
    };

    if (best) {
      const target = best.memory;
      const conflict: ConflictInfo = {
        type: best.analysis.type,
        targetId: target.id,
        similarity: best.analysis.similarity,
        reason: best.analysis.reason,
        detectedAt: at,
        requiresConfirmation: best.analysis.requiresConfirmation,
      };

      if (conflict.requiresConfirmation) {
        memory.status = 'pending_review';
        memory.pendingConflict = conflict;
        memory.relationships.push({ type: 'contradicts', targetId: target.id, createdAt: at });
        this.store.add(memory);
        this.recordDecision({
          actorId,
          type: 'ask_confirmation',
          memoryId: memory.id,
          summary: `Potential ${conflict.type} against ${target.id}. Waiting for the user.`,
        });
        return {
          status: 'pending_confirmation',
          memory,
          conflict,
          message: `Possible ${conflict.type.replace('_', ' ')} of a protected memory. Confirmation needed.`,
        };
      }

      if (conflict.type === 'temporary_exception') {
        memory.relationships.push({ type: 'related_to', targetId: target.id, createdAt: at, note: 'Temporary exception.' });
        this.store.add(memory);
        this.recordDecision({
          actorId,
          type: 'store',
          memoryId: memory.id,
          summary: `Temporary exception stored; standing memory ${target.id} stays valid.`,
        });
        return { status: 'created', memory, conflict, message: 'Temporary exception stored next to the standing fact.' };
      }

      // Correction, refinement or preference change that the rules allow.
      this.supersede(target, memory.id, at);
      memory.relationships.push({ type: 'supersedes', targetId: target.id, createdAt: at, note: conflict.reason });
      memory.versions[0].changeReason = conflict.type === 'refinement' ? 'refined' : 'corrected';
      this.store.add(memory);
      this.recordDecision({
        actorId,
        type: 'supersede',
        memoryId: memory.id,
        summary: `${conflict.type} applied. ${target.id} kept as history.`,
      });
      return { status: 'superseded', memory, conflict, message: `Updated. Old memory ${target.id} is kept as history.` };
    }

    this.store.add(memory);
    this.recordDecision({
      actorId,
      type: 'store',
      memoryId: memory.id,
      summary: `New ${category} memory stored (${origin}, confidence ${confidence.toFixed(2)}).`,
    });
    return { status: 'created', memory, conflict: null, message: 'Memory stored.' };
  }

  private supersede(oldMemory: Memory, newId: string, at: string): void {
    oldMemory.status = 'superseded';
    oldMemory.effectiveUntil = at;
    oldMemory.updatedAt = at;
    oldMemory.relationships.push({ type: 'superseded_by', targetId: newId, createdAt: at });
    const lastVersion = oldMemory.versions[oldMemory.versions.length - 1];
    lastVersion.effectiveUntil = at;
    lastVersion.supersededBy = newId;
    this.store.add(oldMemory);
  }

  /** Confirm or reject a pending contradiction. */
  confirmConflict(memoryId: string, accept: boolean, actorId = 'owner'): AddOutcome {
    const memory = this.store.get(memoryId);
    if (!memory) throw new MnemoValidationError([`Unknown memory: ${memoryId}`]);
    if (memory.status !== 'pending_review' || !memory.pendingConflict) {
      throw new MnemoValidationError(['This memory has no open conflict.']);
    }
    const conflict = memory.pendingConflict;
    const target = this.store.get(conflict.targetId);

    if (!accept) {
      this.store.remove(memory.id);
      this.recordDecision({
        actorId,
        type: 'confirm_reject',
        memoryId: null,
        summary: `Rejected the proposed change to ${conflict.targetId}. The old memory stays current.`,
      });
      return { status: 'refused', memory: null, conflict, message: 'Change rejected. Existing memory kept.' };
    }

    memory.status = 'active';
    memory.updatedAt = nowIso();
    memory.pendingConflict = undefined;
    memory.effectiveFrom = memory.versions[0].effectiveFrom;
    memory.versions[0].changeReason = conflict.type === 'refinement' ? 'refined' : 'corrected';
    if (target && conflict.type !== 'temporary_exception') {
      this.supersede(target, memory.id, nowIso());
      memory.relationships.push({ type: 'supersedes', targetId: target.id, createdAt: nowIso(), note: conflict.reason });
    }
    if (conflict.type === 'temporary_exception') {
      memory.relationships.push({ type: 'related_to', targetId: conflict.targetId, createdAt: nowIso() });
    }
    this.store.add(memory);
    this.recordDecision({
      actorId,
      type: 'confirm_accept',
      memoryId: memory.id,
      summary: `User confirmed the ${conflict.type}. Previous version kept in history.`,
    });
    return { status: 'superseded', memory, conflict, message: 'Change confirmed and applied.' };
  }

  /** Direct edit from the Memory Vault. Always versioned. */
  updateMemory(
    memoryId: string,
    patch: { content?: string; category?: MemoryCategory; confidence?: number; tags?: string[] },
    actorId = 'owner',
  ): Memory {
    const memory = this.store.get(memoryId);
    if (!memory) throw new MnemoValidationError([`Unknown memory: ${memoryId}`]);
    const issues: string[] = [];
    if (patch.content !== undefined) {
      const content = patch.content.trim();
      if (content.length < 3) issues.push('Content must be at least 3 characters.');
      if (content.length > 2000) issues.push('Content must be at most 2000 characters.');
    }
    if (patch.category && !MEMORY_CATEGORIES.includes(patch.category)) issues.push('Unknown category.');
    if (patch.confidence !== undefined && (patch.confidence < 0 || patch.confidence > 1)) {
      issues.push('Confidence must be between 0 and 1.');
    }
    if (issues.length > 0) throw new MnemoValidationError(issues);

    const at = nowIso();
    const lastVersion = memory.versions[memory.versions.length - 1];
    lastVersion.effectiveUntil = at;

    memory.content = patch.content?.trim() ?? memory.content;
    memory.category = patch.category ?? memory.category;
    memory.confidence = patch.confidence ?? memory.confidence;
    memory.tags = patch.tags ?? memory.tags;
    memory.updatedAt = at;
    memory.lastVerifiedAt = at;
    memory.versions.push({
      version: memory.versions.length + 1,
      content: memory.content,
      category: memory.category,
      confidence: memory.confidence,
      origin: 'explicit',
      source: { kind: 'user', note: 'manual edit' },
      rationale: 'Manual edit from the Memory Vault.',
      createdAt: at,
      effectiveFrom: at,
      effectiveUntil: null,
      changeReason: 'revised',
    });
    this.store.add(memory);
    this.recordDecision({ actorId, type: 'store', memoryId: memory.id, summary: 'Manual edit created a new version.' });
    return memory;
  }

  verifyMemory(memoryId: string, actorId = 'owner'): Memory {
    const memory = this.store.get(memoryId);
    if (!memory) throw new MnemoValidationError([`Unknown memory: ${memoryId}`]);
    memory.lastVerifiedAt = nowIso();
    memory.confidence = clamp(memory.confidence + 0.02, 0, 0.99);
    this.store.add(memory);
    this.recordDecision({ actorId, type: 'store', memoryId, summary: 'Memory re-verified by the user.' });
    return memory;
  }

  /** Acquisition agent entry point for free text, deterministic or model-assisted. */
  ingest(text: string, candidates: NewMemoryInput[], actorId = 'owner'): { outcomes: AddOutcome[]; refusal: string | null } {
    if (!text || text.trim().length < 3) {
      throw new MnemoValidationError(['Text must be at least 3 characters.']);
    }
    if (candidates.length === 0) {
      return { outcomes: [], refusal: 'The acquisition agent found no durable fact worth remembering.' };
    }
    const outcomes: AddOutcome[] = [];
    for (const candidate of candidates) {
      outcomes.push(this.addMemory({ ...candidate, actorId }));
    }
    return { outcomes, refusal: null };
  }

  // ---------------------------------------------------------------- retrieval

  retrieve(opts: RetrieveOptions): RetrievalResponse {
    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const at = opts.at ?? nowIso();
    const limit = Math.max(1, Math.min(opts.limit ?? 5, 50));
    const agent = this.authenticate(opts.agentId);
    const query = opts.query.trim();
    const key = cacheKey(agent.id, query, opts.category, at);
    const cached = this.store.cacheGet(key);

    const logs: { memoryId: string; reason: string }[] = [];

    if (cached) {
      const results = cached.ids
        .map((memoryId) => this.store.get(memoryId))
        .filter((m): m is Memory => Boolean(m))
        .map((memory) => ({
          memory,
          score: 1,
          matchedVersion: resolveVersion(memory, at),
          reasons: ['served from the retrieval cache'],
        }));
      const duration = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
      return {
        query,
        agentId: agent.id,
        at,
        results,
        blocked: [],
        candidateCount: cached.ids.length,
        latencyMs: Math.round(duration * 100) / 100,
        tokensReturned: tokensFor(results),
        cacheHit: true,
      };
    }

    const queryTokens = tokenize(query);
    const candidateScores = this.store.candidatesFor(queryTokens);
    const pool = candidateScores.size > 0 ? [...candidateScores.keys()] : this.state.memories.map((m) => m.id);

    // A past `at` asks "what was true then", so superseded history is eligible.
    const asOfPast = (parseTime(at) ?? Date.now()) < Date.now() - 60_000;

    const permitted: Memory[] = [];
    for (const memoryId of pool) {
      const memory = this.store.get(memoryId);
      if (!memory) continue;
      if (opts.category && memory.category !== opts.category) continue;
      if (memory.status === 'pending_review') continue;
      const temporalState = memoryStateAt(memory, at);
      const valid = temporalState === 'current' || (asOfPast && temporalState === 'historical');
      if (!valid) continue;
      const access = this.canAccess(memory, agent);
      if (!access.allowed) {
        this.logAccess({
          agentId: agent.id,
          memoryId: memory.id,
          action: 'deny',
          allowed: false,
          reason: access.reason,
          query,
          at,
        });
        logs.push({ memoryId: memory.id, reason: access.reason });
        continue;
      }
      permitted.push(memory);
    }

    const ctx = { queryTokens, idf: (t: string) => this.store.idf(t), at, category: opts.category };
    const results = rankMemories(permitted, ctx, limit);

    for (const result of results) {
      this.logAccess({
        agentId: agent.id,
        memoryId: result.memory.id,
        action: 'read',
        allowed: true,
        reason: `Retrieved for query "${query}".`,
        query,
        at,
      });
    }

    if (results.length > 0) {
      this.store.cacheSet(key, { ids: results.map((r) => r.memory.id), at: Date.now(), agentId: agent.id });
    }

    const duration = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
    return {
      query,
      agentId: agent.id,
      at,
      results,
      blocked: logs,
      candidateCount: pool.length,
      latencyMs: Math.round(duration * 100) / 100,
      tokensReturned: tokensFor(results),
      cacheHit: false,
    };
  }

  // ------------------------------------------------------------------ learning

  /**
   * Learning profile for one agent.
   *
   * It reads the normal memory table and applies the same rules as retrieval:
   * active, valid at `at`, and allowed by the Context Firewall. Blocked
   * learning memories are counted, never returned.
   */
  learningProfile(agentId: string, at = nowIso()): LearningProfile {
    const agent = this.authenticate(agentId);
    const permitted: Memory[] = [];
    let blockedCount = 0;

    for (const memory of this.state.memories) {
      if (memory.status !== 'active') continue;
      if (!isLearningMemory(memory)) continue;
      if (memoryStateAt(memory, at) !== 'current') continue;
      const access = this.canAccess(memory, agent);
      if (!access.allowed) {
        blockedCount += 1;
        this.logAccess({
          agentId: agent.id,
          memoryId: memory.id,
          action: 'deny',
          allowed: false,
          reason: access.reason,
          query: 'learning profile',
          at,
        });
        continue;
      }
      permitted.push(memory);
    }

    const profile = buildLearningProfile(permitted, at);
    profile.blockedCount = blockedCount;
    if (permitted.length > 0) {
      this.logAccess({
        agentId: agent.id,
        memoryId: null,
        action: 'read',
        allowed: true,
        reason: `Learning profile built from ${permitted.length} permitted memories.`,
        query: 'learning profile',
        at,
      });
    }
    return profile;
  }

  // ---------------------------------------------------------------- forgetting

  lifecyclePreview(at = nowIso()): LifecyclePreview {
    const t = parseTime(at) ?? Date.now();
    const expired: LifecyclePreview['expired'] = [];
    const expiringSoon: LifecyclePreview['expiringSoon'] = [];
    const stale: LifecyclePreview['stale'] = [];
    const historical: LifecyclePreview['historical'] = [];

    for (const memory of this.state.memories) {
      const exp = parseTime(memory.expiresAt);
      if (exp !== null && exp <= t) {
        expired.push({ memory, reason: `Expired ${new Date(exp).toISOString().slice(0, 10)}.` });
      } else if (exp !== null && exp - t <= 3 * DAY) {
        expiringSoon.push({ memory, reason: `Expires ${new Date(exp).toISOString().slice(0, 10)}.` });
      }
      const lastCheck = parseTime(memory.lastVerifiedAt ?? memory.createdAt);
      if (memory.status === 'active' && lastCheck !== null && t - lastCheck > 90 * DAY) {
        stale.push({ memory, reason: 'Not verified for more than 90 days.' });
      }
      if (memory.status === 'superseded' || memory.status === 'expired') {
        historical.push({ memory, reason: `Status is ${memory.status}. Kept for history only.` });
      }
    }

    const redundant = findRedundantPairs(this.state.memories.filter((m) => m.status === 'active')).map((pair) => ({
      keep: pair.keep.id,
      drop: pair.drop,
      similarity: Math.round(pair.similarity * 100) / 100,
      reason: 'Same subject with near-identical content.',
    }));

    return { expired, expiringSoon, stale, redundant, historical };
  }

  /**
   * Forget a memory and prove the deletion across every derived layer.
   * The receipt keeps a content hash, never the content.
   */
  forget(memoryId: string, opts: ForgetOptions = {}): DeletionReceipt {
    const memory = this.store.get(memoryId);
    if (!memory) throw new MnemoValidationError([`Unknown memory: ${memoryId}`]);
    const actorId = opts.actorId ?? 'owner';
    const reason = opts.reason ?? 'Manual forget.';

    const content = memory.content;
    const category = memory.category;
    const subject = memory.subject;
    const contentHash = memoryContentHash(content);
    const subjectHash = hash64(subject);
    const deletedAt = nowIso();

    // Layer 1: primary table + token index + summaries + cache.
    this.store.remove(memory.id);

    // Layer 2: audit rows that quoted the content or the query.
    let scrubbed = 0;
    for (const log of this.state.accessLogs) {
      if (log.memoryId === memoryId) {
        log.query = '[redacted: memory deleted]';
        log.reason = '[redacted: memory deleted]';
        scrubbed += 1;
      }
    }

    // Layer 3: open permission requests about this memory.
    this.state.permissionRequests = this.state.permissionRequests.filter((r) => r.memoryId !== memoryId);

    // Layer 4: chat history. Earlier agent answers may have quoted the memory,
    // so those turns are scrubbed in place instead of left behind.
    let scrubbedTurns = 0;
    const distinctive = tokenize(content).filter((t) => t.length >= 5);
    for (const conversation of this.state.conversations) {
      const title = conversation.title.toLowerCase();
      if (conversation.title.includes(content) || distinctive.some((t) => title.includes(t))) {
        // The title is a truncated copy, so it can hold a fragment of the fact.
        conversation.title = 'Conversation (memory deleted)';
        scrubbedTurns += 1;
      }
      for (const message of conversation.messages) {
        const before = JSON.stringify(message);
        if (message.usedMemories) {
          message.usedMemories = message.usedMemories.filter((entry) => entry.memoryId !== memoryId);
        }
        if (message.pendingMemoryIds) {
          message.pendingMemoryIds = message.pendingMemoryIds.filter((idValue) => idValue !== memoryId);
        }
        if (message.trace) {
          message.trace = message.trace.map((step) =>
            step.detail.includes(content) ? { ...step, detail: '[redacted: memory deleted]' } : step,
          );
        }
        if (message.text.includes(content)) {
          message.text = message.text.split(content).join('[deleted memory]');
        }
        if (JSON.stringify(message) !== before) scrubbedTurns += 1;
      }
    }

    const layersChecked = this.store.scanLayers(memoryId, content, subject);
    const leakageCount = layersChecked.reduce((sum, layer) => sum + layer.matches, 0);
    const verifiedAbsent = layersChecked.every((layer) => !layer.present);

    const receipt: DeletionReceipt = {
      id: id('rcpt'),
      memoryId,
      contentHash,
      category,
      subjectHash,
      reason,
      actorId,
      deletedAt,
      layersChecked,
      verifiedAbsent,
      leakageCount,
    };
    this.state.receipts.push(receipt);
    this.recordDecision({
      actorId,
      type: 'forget',
      memoryId: null,
      summary: `Deleted ${memoryId}. ${layersChecked.length} layers checked, ${scrubbed} log rows scrubbed, ${scrubbedTurns} chat turns scrubbed, verified absent: ${verifiedAbsent}.`,
    });
    this.logAccess({
      agentId: actorId,
      memoryId: null,
      action: 'forget',
      allowed: true,
      reason: `Deletion verified: ${verifiedAbsent ? 'absent from all layers' : 'residue found'}.`,
    });
    return receipt;
  }

  /** Re-run the sweep later, e.g. after a restart or an import. */
  verifyDeletion(receiptId: string): DeletionReceipt {
    const receipt = this.state.receipts.find((r) => r.id === receiptId);
    if (!receipt) throw new MnemoValidationError([`Unknown receipt: ${receiptId}`]);
    // Only ids and tokens remain, so a sweep can look for the id everywhere.
    const memoryHits = this.state.memories.filter((m) => m.id === receipt.memoryId).length;
    let indexHits = 0;
    for (const [, set] of this.store.index) if (set.has(receipt.memoryId)) indexHits += 1;
    const summaryHit = this.store.summaries.has(receipt.memoryId) ? 1 : 0;
    let cacheHits = 0;
    for (const [, entry] of this.store.cache) if (entry.ids.includes(receipt.memoryId)) cacheHits += 1;
    const permissionHits = this.state.permissionRequests.filter((r) => r.memoryId === receipt.memoryId).length;
    const conversationHits = this.state.conversations.filter((c) =>
      JSON.stringify(c).includes(receipt.memoryId),
    ).length;

    receipt.layersChecked = [
      { layer: 'memory_table', present: memoryHits > 0, matches: memoryHits, note: 'Primary memory records.' },
      { layer: 'search_index', present: indexHits > 0, matches: indexHits, note: 'Token index.' },
      { layer: 'summary_store', present: summaryHit > 0, matches: summaryHit, note: 'Derived summaries.' },
      { layer: 'retrieval_cache', present: cacheHits > 0, matches: cacheHits, note: 'Cached result sets.' },
      { layer: 'permission_requests', present: permissionHits > 0, matches: permissionHits, note: 'Open permission requests.' },
      { layer: 'conversation_log', present: conversationHits > 0, matches: conversationHits, note: 'Chat turns that referenced the memory id.' },
    ];
    receipt.leakageCount = receipt.layersChecked.reduce((sum, l) => sum + l.matches, 0);
    receipt.verifiedAbsent = receipt.layersChecked.every((l) => !l.present);
    return receipt;
  }

  // ------------------------------------------------------------------- metrics

  stats() {
    const memories = this.state.memories;
    const active = memories.filter((m) => m.status === 'active');
    const totalTokens = active.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    return {
      total: memories.length,
      active: active.length,
      pending: memories.filter((m) => m.status === 'pending_review').length,
      superseded: memories.filter((m) => m.status === 'superseded').length,
      expired: memories.filter((m) => m.status === 'expired').length,
      inferred: active.filter((m) => m.origin === 'inferred').length,
      explicit: active.filter((m) => m.origin === 'explicit').length,
      avgConfidence: active.length > 0 ? Math.round((active.reduce((s, m) => s + m.confidence, 0) / active.length) * 100) / 100 : 0,
      agents: this.state.agents.length,
      receipts: this.state.receipts.length,
      verifiedDeletions: this.state.receipts.filter((r) => r.verifiedAbsent).length,
      tokensStored: totalTokens,
      conversations: this.state.conversations.length,
      chatTurns: this.state.conversations.reduce((sum, c) => sum + c.messages.length, 0),
      subjectDuplicates: 1 - new Set(active.map((m) => m.subject)).size / Math.max(1, active.length),
    };
  }

  /** Export the whole state as JSON (used by tests and persistence). */
  snapshot(): EngineState {
    return this.state;
  }

  instanceId(): string {
    return this.state.meta.instanceId;
  }

  schemaVersion(): number {
    return SCHEMA_VERSION;
  }

  agentRoles(): AgentRole[] {
    return ['owner', 'personal_assistant', 'study', 'career', 'research'];
  }
}

/** Mean Jaccard helper used by the evaluation lab. */
export function overlap(a: string, b: string): number {
  return jaccard(tokenize(a), tokenize(b));
}

export const oneDayFromNow = (): string => iso(DAY);
