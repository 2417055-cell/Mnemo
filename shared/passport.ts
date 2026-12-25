/**
 * Portable Memory Passport.
 *
 * A package is self-describing, versioned, checksummed and optionally
 * encrypted with WebCrypto (browser and Node both provide it).
 * Import always runs a preview first, so a user can see what will change.
 */

import type {
  AgentPermissions,
  EncryptedPassport,
  EngineState,
  ImportConflict,
  ImportPreview,
  ImportReport,
  Memory,
  PassportPackage,
  PortableMemory,
} from './types';
import { MEMORY_CATEGORIES, PROTECTED_CATEGORIES, SCHEMA_VERSION } from './types';
import { MnemoEngine } from './engine';
import { analyzeChange } from './contradiction';
import {
  b64ToBytes,
  bytesToB64,
  fromBase64Url,
  hash64,
  id,
  nowIso,
  parseTime,
  toBase64Url,
  tokenize,
  dice,
} from './utils';

const PASSPORT_KIND = 'mnemo.memory.passport' as const;
const ENCRYPTED_KIND = 'mnemo.memory.passport.encrypted' as const;

const cryptoApi = (): Crypto => {
  const api = globalThis.crypto;
  if (!api?.subtle) throw new Error('WebCrypto is not available in this runtime.');
  return api;
};

/** Copy bytes into a plain ArrayBuffer for WebCrypto, which rejects shared buffers. */
const buf = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

export function toPortable(memory: Memory): PortableMemory {
  return {
    id: memory.id,
    subject: memory.subject,
    content: memory.content,
    category: memory.category,
    tags: [...memory.tags],
    confidence: memory.confidence,
    origin: memory.origin,
    source: { ...memory.source },
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
    lastVerifiedAt: memory.lastVerifiedAt,
    effectiveFrom: memory.effectiveFrom,
    effectiveUntil: memory.effectiveUntil,
    expiresAt: memory.expiresAt,
    versions: memory.versions.map((v) => ({ ...v, source: { ...v.source } })),
    relationships: memory.relationships.map((r) => ({ ...r })),
    allowedAgents: memory.allowedAgents === 'inherit' ? 'inherit' : [...memory.allowedAgents],
    contentHash: hash64(memory.content),
  };
}

export interface ExportOptions {
  memoryIds?: string[];
  includeAgents?: boolean;
  includeHistory?: boolean;
  actorId?: string;
}

export function buildPassport(engine: MnemoEngine, opts: ExportOptions = {}): PassportPackage {
  const actorId = opts.actorId ?? 'owner';
  if (engine.getAgent(actorId)?.role !== 'owner') {
    throw new Error('Only the owner can export a memory passport.');
  }
  const selected = opts.memoryIds && opts.memoryIds.length > 0
    ? engine.state.memories.filter((m) => opts.memoryIds!.includes(m.id))
    : engine.state.memories.filter((m) => m.status === 'active' || m.status === 'superseded');

  const memories = selected.map((memory) => {
    const portable = toPortable(memory);
    if (opts.includeHistory === false) portable.versions = portable.versions.slice(-1);
    return portable;
  });

  const agents = opts.includeAgents === false
    ? []
    : engine.state.agents
        .filter((a) => a.role !== 'owner')
        .map((a) => ({ id: a.id, name: a.name, role: a.role, permissions: { ...a.permissions } }));

  const base = {
    kind: PASSPORT_KIND,
    schemaVersion: SCHEMA_VERSION,
    instanceId: engine.instanceId(),
    createdAt: nowIso(),
    exportedBy: actorId,
    encryption: 'none' as const,
    memories,
    agents,
  };

  const checksum = hash64(
    JSON.stringify({ instanceId: base.instanceId, createdAt: base.createdAt, memories: memories.map((m) => [m.id, m.contentHash]) }),
  );

  engine.recordDecision({
    actorId,
    type: 'export',
    memoryId: null,
    summary: `Passport with ${memories.length} memories exported.`,
  });

  return { ...base, checksum };
}

function assertPassportShape(value: unknown): string[] {
  const issues: string[] = [];
  if (!value || typeof value !== 'object') return ['Package is not an object.'];
  const pkg = value as Partial<PassportPackage>;
  if (pkg.kind !== PASSPORT_KIND) issues.push('Not a Mnemo passport package.');
  if (pkg.schemaVersion !== SCHEMA_VERSION) issues.push(`Unsupported schema version: ${pkg.schemaVersion ?? 'missing'} (expected ${SCHEMA_VERSION}).`);
  if (!Array.isArray(pkg.memories)) issues.push('memories must be an array.');
  return issues;
}

export async function encryptPassport(pkg: PassportPackage, passphrase: string): Promise<EncryptedPassport> {
  if (passphrase.length < 8) throw new Error('Passphrase must have at least 8 characters.');
  const api = cryptoApi();
  const salt = api.getRandomValues(new Uint8Array(16));
  const iv = api.getRandomValues(new Uint8Array(12));
  const iterations = 210_000;
  const keyMaterial = await api.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const key = await api.subtle.deriveKey(
    { name: 'PBKDF2', salt: buf(salt), iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const ciphertext = await api.subtle.encrypt(
    { name: 'AES-GCM', iv: buf(iv) },
    key,
    buf(new TextEncoder().encode(JSON.stringify(pkg))),
  );
  return {
    kind: ENCRYPTED_KIND,
    schemaVersion: SCHEMA_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: toBase64Url(bytesToB64(salt)),
    iv: toBase64Url(bytesToB64(iv)),
    ciphertext: toBase64Url(bytesToB64(new Uint8Array(ciphertext))),
  };
}

export async function decryptPassport(enc: EncryptedPassport, passphrase: string): Promise<PassportPackage> {
  if (!enc || enc.kind !== ENCRYPTED_KIND) throw new Error('Not an encrypted Mnemo passport.');
  const api = cryptoApi();
  const salt = b64ToBytes(fromBase64Url(enc.salt));
  const iv = b64ToBytes(fromBase64Url(enc.iv));
  const data = b64ToBytes(fromBase64Url(enc.ciphertext));
  const keyMaterial = await api.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const key = await api.subtle.deriveKey(
    { name: 'PBKDF2', salt: buf(salt), iterations: enc.iterations ?? 210_000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  let plaintext: ArrayBuffer;
  try {
    plaintext = await api.subtle.decrypt({ name: 'AES-GCM', iv: buf(iv) }, key, buf(data));
  } catch {
    throw new Error('Decryption failed. Wrong passphrase or damaged package.');
  }
  const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as PassportPackage;
  const issues = assertPassportShape(parsed);
  if (issues.length > 0) throw new Error(issues.join(' '));
  return parsed;
}

/** Resolve an object that is either a plain or an encrypted package. */
export async function readPassport(raw: unknown, passphrase?: string): Promise<PassportPackage> {
  if (!raw || typeof raw !== 'object') throw new Error('Package is empty.');
  const maybeEncrypted = raw as EncryptedPassport;
  if (maybeEncrypted.kind === ENCRYPTED_KIND) {
    if (!passphrase) throw new Error('This package is encrypted. A passphrase is required.');
    return decryptPassport(maybeEncrypted, passphrase);
  }
  const issues = assertPassportShape(raw);
  if (issues.length > 0) throw new Error(issues.join(' '));
  return raw as PassportPackage;
}

function validatePortableMemory(value: unknown): string[] {
  const issues: string[] = [];
  if (!value || typeof value !== 'object') return ['Memory entry is not an object.'];
  const m = value as Partial<PortableMemory>;
  if (!m.content || typeof m.content !== 'string' || m.content.trim().length < 3) issues.push('Memory content is missing or too short.');
  if (!m.category || !MEMORY_CATEGORIES.includes(m.category)) issues.push(`Memory category is invalid: ${String(m.category)}`);
  if (typeof m.confidence !== 'number' || m.confidence < 0 || m.confidence > 1) issues.push('Memory confidence is out of range.');
  if (!m.origin || !['explicit', 'inferred'].includes(m.origin)) issues.push('Memory origin is invalid.');
  if (parseTime(m.createdAt ?? '') === null) issues.push('Memory createdAt is not a valid date.');
  if (m.versions !== undefined && !Array.isArray(m.versions)) issues.push('Memory versions must be an array.');
  return issues;
}

/** Inspect a package before import. Reads only; changes nothing. */
export async function previewImport(engine: MnemoEngine, raw: unknown, passphrase?: string): Promise<ImportPreview> {
  let pkg: PassportPackage;
  try {
    pkg = await readPassport(raw, passphrase);
  } catch (error) {
    return {
      valid: false,
      errors: [(error as Error).message],
      package: null,
      add: [],
      duplicates: [],
      conflicts: [],
      agents: [],
    };
  }

  const errors: string[] = [];
  const add: PortableMemory[] = [];
  const duplicates: PortableMemory[] = [];
  const conflicts: ImportConflict[] = [];

  pkg.memories.forEach((memory, index) => {
    const issues = validatePortableMemory(memory);
    if (issues.length > 0) {
      errors.push(`Memory ${index + 1}: ${issues.join(' ')}`);
      return;
    }
    const existing = engine.state.memories;
    const byHash = existing.find((m) => m.content.trim() === memory.content.trim());
    if (byHash) {
      duplicates.push(memory);
      return;
    }
    const bySubject = existing.filter((m) => m.subject === memory.subject);
    if (bySubject.length > 0) {
      const comparator = bySubject[0];
      const analysis = analyzeChange(comparator, {
        content: memory.content,
        category: memory.category,
        subject: memory.subject,
        origin: memory.origin,
        confidence: memory.confidence,
      });
      const incomingNewer = (parseTime(memory.updatedAt) ?? 0) > (parseTime(comparator.updatedAt) ?? 0);
      conflicts.push({
        incomingId: memory.id,
        existingId: comparator.id,
        subject: memory.subject,
        reason: analysis.reason,
        resolution: analysis.type === 'duplicate' ? 'duplicate' : incomingNewer ? 'incoming_newer' : 'existing_newer',
      });
      if (analysis.type === 'duplicate') {
        duplicates.push(memory);
      }
    }
    add.push(memory);
  });

  return {
    valid: errors.length === 0,
    errors,
    package: {
      schemaVersion: pkg.schemaVersion,
      exportedBy: pkg.exportedBy,
      createdAt: pkg.createdAt,
      encryption: pkg.encryption,
      memories: pkg.memories.length,
    },
    add,
    duplicates,
    conflicts,
    agents: pkg.agents ?? [],
  };
}

export interface ImportOptions {
  policy?: 'newer_wins' | 'keep_existing' | 'skip_conflicts';
  actorId?: string;
  passphrase?: string;
}

/** Import validated memories. Protected categories still go through confirmation. */
export async function importPassport(engine: MnemoEngine, raw: unknown, opts: ImportOptions = {}): Promise<ImportReport> {
  const actorId = opts.actorId ?? 'owner';
  if (engine.getAgent(actorId)?.role !== 'owner') throw new Error('Only the owner can import a passport.');
  const policy = opts.policy ?? 'newer_wins';
  const preview = await previewImport(engine, raw, opts.passphrase);
  if (!preview.package) throw new Error(preview.errors.join(' ') || 'Invalid package.');
  if (preview.errors.length > 0) throw new Error(`Package has invalid entries: ${preview.errors.join(' ')}`);

  const pkg = await readPassport(raw, opts.passphrase);
  const remappedIds: Record<string, string> = {};
  let imported = 0;
  let skipped = 0;
  let merged = 0;
  let agentsAdded = 0;

  // Rebuild agents into this instance when their ids do not exist yet.
  for (const agent of pkg.agents ?? []) {
    if (engine.state.agents.some((a) => a.id === agent.id)) continue;
    engine.state.agents.push({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      description: 'Imported with a memory passport.',
      permissions: agent.permissions as AgentPermissions,
      suspended: true,
      createdAt: nowIso(),
    });
    agentsAdded += 1;
  }

  const ensureId = (incoming: string): string => {
    if (!engine.state.memories.some((m) => m.id === incoming) && !remappedIds[incoming]) return incoming;
    const fresh = id('mem');
    remappedIds[incoming] = fresh;
    return fresh;
  };

  for (const portable of pkg.memories) {
    const existingSameContent = engine.state.memories.find((m) => m.content.trim() === portable.content.trim());
    if (existingSameContent) {
      skipped += 1;
      continue;
    }
    const existingSubject = engine.state.memories.filter((m) => m.subject === portable.subject && m.status === 'active');
    const comparator = existingSubject[0];
    if (comparator) {
      if (policy === 'keep_existing') {
        skipped += 1;
        continue;
      }
      if (policy === 'skip_conflicts') {
        skipped += 1;
        continue;
      }
      const incomingNewer = (parseTime(portable.updatedAt) ?? 0) > (parseTime(comparator.updatedAt) ?? 0);
      if (!incomingNewer) {
        skipped += 1;
        continue;
      }
      const protectedChange = PROTECTED_CATEGORIES.includes(comparator.category) || PROTECTED_CATEGORIES.includes(portable.category);
      if (protectedChange) {
        // Never import over a protected memory silently: queue a confirmation.
        const outcome = engine.addMemory({
          content: portable.content,
          category: portable.category,
          subject: portable.subject,
          origin: portable.origin,
          confidence: portable.confidence,
          source: { kind: 'import', note: pkg.instanceId },
          rationale: 'Imported from a memory passport.',
          actorId,
          tags: portable.tags,
        });
        if (outcome.status === 'pending_confirmation') merged += 1;
        else skipped += 1;
        continue;
      }
    }

    const memoryId = ensureId(portable.id);
    const versions = portable.versions?.length
      ? portable.versions.map((v, i) => ({ ...v, version: i + 1 }))
      : [
          {
            version: 1,
            content: portable.content,
            category: portable.category,
            confidence: portable.confidence,
            origin: portable.origin,
            source: portable.source,
            rationale: 'Imported from a memory passport.',
            createdAt: portable.createdAt,
            effectiveFrom: portable.effectiveFrom,
            effectiveUntil: portable.effectiveUntil,
            changeReason: 'imported' as const,
          },
        ];

    const memory: Memory = {
      id: memoryId,
      subject: portable.subject,
      content: portable.content,
      category: portable.category,
      tags: portable.tags ?? [],
      confidence: portable.confidence,
      origin: portable.origin,
      source: { ...portable.source, kind: 'import', note: portable.source.note ?? `from ${pkg.instanceId}` },
      status: 'active',
      createdAt: portable.createdAt,
      updatedAt: portable.updatedAt,
      lastVerifiedAt: portable.lastVerifiedAt,
      effectiveFrom: portable.effectiveFrom,
      effectiveUntil: portable.effectiveUntil,
      expiresAt: portable.expiresAt,
      versions,
      relationships: (portable.relationships ?? []).map((r) => ({ ...r, targetId: remappedIds[r.targetId] ?? r.targetId })),
      allowedAgents: portable.allowedAgents ?? 'inherit',
    };
    engine.store.add(memory);
    imported += 1;
    if (comparator && policy === 'newer_wins') {
      comparator.status = 'superseded';
      comparator.effectiveUntil = nowIso();
      comparator.relationships.push({ type: 'superseded_by', targetId: memoryId, createdAt: nowIso(), note: 'Cross-instance import.' });
      engine.store.add(comparator);
    }
  }

  engine.recordDecision({
    actorId,
    type: 'import',
    memoryId: null,
    summary: `Imported ${imported} memories, skipped ${skipped}, merged ${merged} from ${pkg.instanceId}.`,
  });

  return { imported, skipped, merged, remappedIds, conflicts: preview.conflicts, agentsAdded };
}

export function passportSize(pkg: PassportPackage | EncryptedPassport): number {
  return JSON.stringify(pkg).length;
}

/** Export a compact JSON string with stable key order for the UI download. */
export function stringifyPackage(pkg: PassportPackage | EncryptedPassport): string {
  return JSON.stringify(pkg, null, 2);
}

export function packageFingerprint(state: EngineState): string {
  return hash64(JSON.stringify(state.memories.map((m) => [m.id, m.updatedAt])));
}

export function memorySimilarity(a: string, b: string): number {
  return Math.round(dice(tokenize(a), tokenize(b)) * 100) / 100;
}
