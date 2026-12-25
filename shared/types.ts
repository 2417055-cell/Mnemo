/**
 * Mnemo memory schema (v2).
 *
 * One rule governs every field: a stored memory must be able to answer
 * "who said this, when, how sure am I, and is it still true?".
 */

export const SCHEMA_VERSION = 3;

export const MEMORY_CATEGORIES = [
  'identity',
  'preference',
  'location',
  'study',
  'career',
  'project',
  'health',
  'general',
] as const;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

/** Categories where a silent overwrite is never acceptable. */
export const PROTECTED_CATEGORIES: MemoryCategory[] = ['identity', 'preference', 'health'];

export type MemoryStatus = 'active' | 'superseded' | 'expired' | 'pending_review';

/** Direct user statement vs. something the system worked out. */
export type Origin = 'explicit' | 'inferred';

export type SourceKind = 'user' | 'agent' | 'import' | 'system' | 'llm';

export interface MemorySource {
  kind: SourceKind;
  agentId?: string;
  note?: string;
  /** Free text evidence: the sentence the memory came from. */
  evidence?: string;
}

export type ChangeReason =
  | 'created'
  | 'corrected'
  | 'refined'
  | 'revised'
  | 'restored'
  | 'imported';

export interface MemoryVersion {
  version: number;
  content: string;
  category: MemoryCategory;
  confidence: number;
  origin: Origin;
  source: MemorySource;
  rationale: string;
  createdAt: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  changeReason: ChangeReason;
  supersededBy?: string;
}

export type RelationshipType =
  | 'supersedes'
  | 'superseded_by'
  | 'contradicts'
  | 'duplicate_of'
  | 'related_to'
  | 'derived_from';

export interface Relationship {
  type: RelationshipType;
  targetId: string;
  createdAt: string;
  note?: string;
}

export type ConflictType =
  | 'none'
  | 'duplicate'
  | 'correction'
  | 'preference_change'
  | 'temporary_exception'
  | 'refinement';

export interface ConflictInfo {
  type: ConflictType;
  targetId: string;
  similarity: number;
  reason: string;
  detectedAt: string;
  requiresConfirmation: boolean;
}

export interface Memory {
  id: string;
  /** Stable key used to compare two statements about the same thing. */
  subject: string;
  content: string;
  category: MemoryCategory;
  tags: string[];
  confidence: number;
  origin: Origin;
  source: MemorySource;
  status: MemoryStatus;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  /** Hard expiry for temporary memories. */
  expiresAt: string | null;
  versions: MemoryVersion[];
  relationships: Relationship[];
  /** Per-memory access list. 'inherit' means "use the agent's category rules". */
  allowedAgents: string[] | 'inherit';
  pendingConflict?: ConflictInfo;
}

export interface NewMemoryInput {
  content: string;
  category?: MemoryCategory;
  subject?: string;
  tags?: string[];
  confidence?: number;
  origin?: Origin;
  source?: MemorySource;
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  expiresAt?: string | null;
  allowedAgents?: string[] | 'inherit';
  rationale?: string;
  actorId?: string;
  at?: string;
}

export type AgentRole =
  | 'personal_assistant'
  | 'study'
  | 'career'
  | 'research'
  | 'owner';

export interface AgentPermissions {
  categories: MemoryCategory[] | 'all';
  deniedCategories: MemoryCategory[];
  allowExplicitOnly: boolean;
}

export interface Agent {
  id: string;
  name: string;
  role: AgentRole;
  description: string;
  permissions: AgentPermissions;
  suspended: boolean;
  createdAt: string;
}

export type AccessAction = 'read' | 'write' | 'forget' | 'grant' | 'request' | 'deny';

export interface AccessLog {
  id: string;
  agentId: string;
  memoryId: string | null;
  action: AccessAction;
  allowed: boolean;
  reason: string;
  query: string | null;
  at: string;
}

export interface PermissionRequest {
  id: string;
  agentId: string;
  requestedBy: string;
  category: MemoryCategory | null;
  memoryId: string | null;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

export interface Decision {
  id: string;
  at: string;
  actorId: string;
  type:
    | 'store'
    | 'refuse'
    | 'merge_duplicate'
    | 'supersede'
    | 'ask_confirmation'
    | 'confirm_accept'
    | 'confirm_reject'
    | 'forget'
    | 'grant'
    | 'deny'
    | 'import'
    | 'export';
  memoryId: string | null;
  summary: string;
}

/** Deletion audit receipt: proves the delete, keeps no content. */
export interface DeletionReceipt {
  id: string;
  memoryId: string;
  contentHash: string;
  category: MemoryCategory;
  subjectHash: string;
  reason: string;
  actorId: string;
  deletedAt: string;
  layersChecked: DeletionLayerCheck[];
  verifiedAbsent: boolean;
  leakageCount: number;
}

export interface DeletionLayerCheck {
  layer: string;
  present: boolean;
  matches: number;
  note: string;
}

export interface RetrievalResult {
  memory: Memory;
  score: number;
  matchedVersion: MemoryVersion;
  reasons: string[];
}

export interface RetrievalResponse {
  query: string;
  agentId: string;
  at: string;
  results: RetrievalResult[];
  blocked: { memoryId: string; reason: string }[];
  candidateCount: number;
  latencyMs: number;
  tokensReturned: number;
  cacheHit: boolean;
}

export interface ChatTraceStep {
  phase: 'extract' | 'store' | 'conflict' | 'retrieve' | 'permission' | 'forget' | 'answer';
  label: string;
  detail: string;
  ok: boolean;
}

export interface ChatMemoryUse {
  memoryId: string;
  content: string;
  category: MemoryCategory;
  origin: Origin;
  confidence: number;
  score: number;
  reasons: string[];
}

export interface ChatSource {
  docId: string;
  documentName: string;
  page: number | null;
  slide: number | null;
  heading: string | null;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'agent';
  text: string;
  at: string;
  agentId: string;
  mode?: 'llm' | 'deterministic';
  trace?: ChatTraceStep[];
  usedMemories?: ChatMemoryUse[];
  blocked?: { memoryId: string; reason: string }[];
  pendingMemoryIds?: string[];
  receiptId?: string;
  /** Uploaded document sections used for this answer. Never personal memory. */
  sources?: ChatSource[];
}

export interface Conversation {
  id: string;
  agentId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface EngineState {
  meta: {
    instanceId: string;
    createdAt: string;
    schemaVersion: number;
  };
  memories: Memory[];
  agents: Agent[];
  accessLogs: AccessLog[];
  decisions: Decision[];
  receipts: DeletionReceipt[];
  permissionRequests: PermissionRequest[];
  conversations: Conversation[];
}

export interface PortableMemory {
  id: string;
  subject: string;
  content: string;
  category: MemoryCategory;
  tags: string[];
  confidence: number;
  origin: Origin;
  source: MemorySource;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  expiresAt: string | null;
  versions: MemoryVersion[];
  relationships: Relationship[];
  allowedAgents: string[] | 'inherit';
  contentHash: string;
}

export interface PassportPackage {
  kind: 'mnemo.memory.passport';
  schemaVersion: number;
  instanceId: string;
  createdAt: string;
  exportedBy: string;
  encryption: 'none' | 'aes-256-gcm';
  memories: PortableMemory[];
  agents: { id: string; name: string; role: AgentRole; permissions: AgentPermissions }[];
  checksum: string;
}

export interface EncryptedPassport {
  kind: 'mnemo.memory.passport.encrypted';
  schemaVersion: number;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface ImportConflict {
  incomingId: string;
  existingId: string;
  subject: string;
  reason: string;
  resolution: 'incoming_newer' | 'existing_newer' | 'duplicate' | 'ambiguous';
}

export interface ImportPreview {
  valid: boolean;
  errors: string[];
  package: {
    schemaVersion: number;
    exportedBy: string;
    createdAt: string;
    encryption: PassportPackage['encryption'];
    memories: number;
  } | null;
  add: PortableMemory[];
  duplicates: PortableMemory[];
  conflicts: ImportConflict[];
  agents: PassportPackage['agents'];
}

export interface ImportReport {
  imported: number;
  skipped: number;
  merged: number;
  remappedIds: Record<string, string>;
  conflicts: ImportConflict[];
  agentsAdded: number;
}
