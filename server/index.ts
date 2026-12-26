/**
 * Mnemo API server.
 *
 * Every request resolves to exactly one workspace:
 *   - a signed-in account gets its own private engine and JSON file;
 *   - no token gets the shared demo workspace (clearly labelled in the UI).
 *
 * API keys stay in this process. The browser never receives them.
 */

import express, { type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { MnemoEngine, MnemoValidationError } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { buildDemoEngine } from '../shared/seed';
import { buildPassport, importPassport, previewImport, stringifyPackage } from '../shared/passport';
import { extractDeterministic } from '../shared/classify';
import { extractWithLlm, composeAnswerWithLlm, generatePracticeWithLlm, llmStatus, readLlmConfig } from '../shared/llm';
import { runLab } from '../shared/lab';
import { handleTurn, validateMessage } from '../shared/agent';
import { MEMORY_CATEGORIES } from '../shared/types';
import type { AgentPermissions, MemoryCategory, NewMemoryInput } from '../shared/types';
import { attachPersistence, loadState, readEnvFile } from './persistence';
import { AccountError, AccountService, normalizeEmail } from './accounts';
import { DocumentService, DocumentStoreError } from './document-store';
import { NoteService, NoteStoreError } from './note-store';
import { deterministicPractice, type PracticeExcerpt, type PracticeKind, type PracticeQuestion } from '../shared/practice';
import { DocumentParseError, parseUploadedDocument } from './document-parse';
import { DOCUMENT_LIMITS } from '../shared/documents';
import { nowIso } from '../shared/utils';

readEnvFile();

const PORT = Number(process.env.PORT ?? 8787);
const DATA_FILE = process.env.MNEMO_DATA_FILE ?? resolve('data/mnemo.json');
const ACCOUNTS_FILE = process.env.MNEMO_ACCOUNTS_FILE ?? resolve('data/accounts.json');
const WORKSPACE_DIR = process.env.MNEMO_WORKSPACE_DIR ?? resolve('data/workspaces');
const DOCUMENTS_DIR = process.env.MNEMO_DOCS_DIR ?? resolve('data/documents');
const NOTES_DIR = process.env.MNEMO_NOTES_DIR ?? resolve('data/notes');

function createDemoEngine(reset = false): MnemoEngine {
  const saved = loadState(DATA_FILE);
  if (!reset && saved && saved.memories.length > 0) {
    return new MnemoEngine(MnemoStore.fromJSON(saved));
  }
  return buildDemoEngine();
}

const accounts = new AccountService(ACCOUNTS_FILE, WORKSPACE_DIR);
const documents = new DocumentService(DOCUMENTS_DIR);
const notes = new NoteService(NOTES_DIR);
let demoEngine = createDemoEngine();
attachPersistence(demoEngine.store, { filePath: DATA_FILE });

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

interface WorkspaceContext {
  engine: MnemoEngine;
  principal: { kind: 'account' | 'demo'; email: string | null };
  /** Disk namespace for this workspace's private documents. */
  workspaceKey: string;
  /** Saved first name for a signed-in account, if any. */
  firstName: string | null;
}

/** The account fields that are safe to send to the browser. */
function publicAccount(account: { email: string; firstName?: string; createdAt: string }) {
  return { email: account.email, firstName: account.firstName ?? null, createdAt: account.createdAt };
}

function bearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function contextFor(req: Request): WorkspaceContext {
  const token = bearer(req);
  const account = token ? accounts.authenticate(token) : null;
  if (account) {
    return {
      engine: accounts.engineFor(account),
      principal: { kind: 'account', email: account.email },
      workspaceKey: account.workspaceId,
      firstName: account.firstName ?? null,
    };
  }
  return { engine: demoEngine, principal: { kind: 'demo', email: null }, workspaceKey: 'demo', firstName: null };
}

function snapshot(engine: MnemoEngine, principal: WorkspaceContext['principal']) {
  return {
    state: engine.state,
    stats: engine.stats(),
    lifecycle: engine.lifecyclePreview(),
    llm: llmStatus(readLlmConfig()),
    categories: MEMORY_CATEGORIES,
    serverTime: nowIso(),
    principal,
    demoOpen: true,
  };
}

function chatHandler(req: Request, res: Response, next: NextFunction): void {
  const { engine, principal, workspaceKey, firstName } = contextFor(req);
  const issues = validateMessage(req.body?.message);
  if (issues) {
    res.status(400).json({ error: issues });
    return;
  }
  const config = readLlmConfig();
  const useLlm = req.body?.useLlm !== false;
  // Documents the student picked in the chat. Unknown ids are ignored by the
  // search, so a request cannot read a document from another account.
  const documentIds = Array.isArray(req.body?.documentIds)
    ? req.body.documentIds.filter((value: unknown): value is string => typeof value === 'string').slice(0, 20)
    : undefined;
  const withLlm = useLlm && Boolean(config.apiKey);
  const fallbackReason =
    useLlm && !config.apiKey
      ? `No ${config.keyName} is configured. The deterministic agent ran and its reply is labelled deterministic.`
      : null;

  handleTurn(engine, {
    message: req.body.message,
    agentId: typeof req.body?.agentId === 'string' ? req.body.agentId : 'owner',
    conversationId: typeof req.body?.conversationId === 'string' ? req.body.conversationId : undefined,
    extractor: withLlm ? (text) => extractWithLlm(text, config) : undefined,
    extractorLabel: withLlm ? 'llm' : 'deterministic',
    composer: withLlm
      ? (question, memories, learningContext, history, documentContext) =>
          composeAnswerWithLlm(question, memories, config, fetch, learningContext, history, documentContext, firstName)
      : undefined,
    documents: {
      search: (question) =>
        documents.search(
          workspaceKey,
          question,
          typeof req.body?.agentId === 'string' ? req.body.agentId : 'owner',
          6,
          documentIds,
        ),
    },
    fallbackReason,
  })
    .then((result) => {
      res.json({ ...result, state: snapshot(engine, principal) });
    })
    .catch(next);
}

// ------------------------------------------------------------------ accounts

const loginAttempts = new Map<string, { count: number; first: number }>();

function rateLimit(key: string, limit = 8, windowMs = 10 * 60_000): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.first > windowMs) {
    loginAttempts.set(key, { count: 1, first: now });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

app.post('/api/auth/register', (req, res) => {
  const key = `register:${req.ip}`;
  if (!rateLimit(key, 6)) {
    res.status(429).json({ error: 'Too many registration attempts. Try again later.' });
    return;
  }
  const { account, token } = accounts.register(req.body?.email, req.body?.password, req.body?.firstName);
  res.status(201).json({
    token,
    account: publicAccount(account),
    state: snapshot(accounts.engineFor(account), { kind: 'account', email: account.email }),
  });
});

app.post('/api/auth/login', (req, res) => {
  let email = 'unknown';
  try {
    email = normalizeEmail(req.body?.email);
  } catch {
    // Keep the limiter key stable for malformed emails.
  }
  if (!rateLimit(`login:${req.ip}:${email}`)) {
    res.status(429).json({ error: 'Too many failed sign-in attempts. Try again in 10 minutes.' });
    return;
  }
  const { account, token } = accounts.login(req.body?.email, req.body?.password);
  res.json({
    token,
    account: publicAccount(account),
    state: snapshot(accounts.engineFor(account), { kind: 'account', email: account.email }),
  });
});

app.post('/api/auth/logout', (req, res) => {
  accounts.logout(bearer(req));
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const token = bearer(req);
  const account = token ? accounts.authenticate(token) : null;
  if (!account) {
    res.json({ account: null, principal: { kind: 'demo', email: null } });
    return;
  }
  res.json({
    account: publicAccount(account),
    principal: { kind: 'account', email: account.email },
  });
});

app.patch('/api/auth/profile', (req, res) => {
  const token = bearer(req);
  const account = token ? accounts.authenticate(token) : null;
  if (!account) {
    res.status(401).json({ error: 'Sign in to update your profile.' });
    return;
  }
  const updated = accounts.setFirstName(account, req.body?.firstName);
  res.json({ account: publicAccount(updated), principal: { kind: 'account', email: updated.email } });
});

// ------------------------------------------------------------------ memories

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: nowIso(), llm: llmStatus(readLlmConfig()), accounts: accounts.accountCount() });
});

// ---------------------------------------------------------------- documents

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DOCUMENT_LIMITS.maxBytes, files: 1, fields: 4 },
});

const uploadAttempts = new Map<string, { count: number; first: number }>();

function allowUpload(email: string): boolean {
  const now = Date.now();
  const entry = uploadAttempts.get(email);
  if (!entry || now - entry.first > 60 * 60_000) {
    uploadAttempts.set(email, { count: 1, first: now });
    return true;
  }
  entry.count += 1;
  return entry.count <= 20;
}

app.get('/api/documents', (req, res) => {
  const { principal, workspaceKey } = contextFor(req);
  if (principal.kind !== 'account') {
    res.json({ documents: [], requiresAccount: true });
    return;
  }
  res.json({ documents: documents.list(workspaceKey), requiresAccount: false });
});

app.post('/api/documents', upload.single('file'), async (req, res, next) => {
  try {
    const { principal, workspaceKey } = contextFor(req);
    if (principal.kind !== 'account') {
      res.status(401).json({
        error: 'Sign in to upload study documents. Documents stay in your private workspace and are never shared.',
      });
      return;
    }
    if (!allowUpload(principal.email ?? 'account')) {
      res.status(429).json({ error: 'Too many uploads. Try again in an hour.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Choose a PDF, PPT, PPTX or DOCX file to upload.' });
      return;
    }
    const parsed = await parseUploadedDocument(req.file.buffer, req.file.originalname, req.file.mimetype);
    const summary = documents.add(workspaceKey, req.file.originalname, parsed, req.file.size);
    res.status(201).json({
      document: summary,
      documents: documents.list(workspaceKey),
      memoryNote: 'Document content is kept separate from personal memory. Nothing was saved as a memory.',
    });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/documents/:id', (req, res, next) => {
  try {
    const { engine, principal, workspaceKey } = contextFor(req);
    if (principal.kind !== 'account') {
      res.status(401).json({ error: 'Sign in to manage your documents.' });
      return;
    }
    const removed = documents.delete(workspaceKey, req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'Document not found in this workspace.' });
      return;
    }
    const answersRemoved = documents.scrubConversations(engine, removed.id, removed.name);
    res.json({
      ok: true,
      removed,
      answersRemoved,
      documents: documents.list(workspaceKey),
      memoryNote: 'The document record, its extracted text and its retrieval index are gone.',
    });
  } catch (error) {
    next(error);
  }
});

// -------------------------------------------------------------------- notes

app.get('/api/notes', (req, res) => {
  const { workspaceKey } = contextFor(req);
  res.json({ notes: notes.list(workspaceKey) });
});

app.post('/api/notes', (req, res) => {
  const { workspaceKey } = contextFor(req);
  const note = notes.create(workspaceKey, req.body ?? {});
  res.status(201).json({ note, notes: notes.list(workspaceKey) });
});

app.patch('/api/notes/:id', (req, res) => {
  const { workspaceKey } = contextFor(req);
  const note = notes.update(workspaceKey, req.params.id, req.body ?? {});
  res.json({ note, notes: notes.list(workspaceKey) });
});

app.delete('/api/notes/:id', (req, res) => {
  const { workspaceKey } = contextFor(req);
  const removed = notes.delete(workspaceKey, req.params.id);
  res.json({ ok: true, removed, notes: notes.list(workspaceKey) });
});

// ----------------------------------------------------------------- practice

/** Build numbered excerpts from the caller's own documents only. */
function practiceExcerpts(workspaceKey: string, ids?: string[]): PracticeExcerpt[] {
  const excerpts: PracticeExcerpt[] = [];
  for (const summary of documents.list(workspaceKey)) {
    if (ids && ids.length > 0 && !ids.includes(summary.id)) continue;
    const stored = documents.get(workspaceKey, summary.id);
    if (!stored) continue;
    for (const section of stored.sections) {
      const text = section.text.trim();
      if (text.length < 40) continue;
      excerpts.push({
        ref: `S${excerpts.length + 1}`,
        docId: stored.id,
        documentName: stored.name,
        citeName: stored.citeName,
        kind: stored.kind,
        page: section.page,
        slide: section.slide,
        heading: section.heading,
        text: text.slice(0, 1400),
      });
      if (excerpts.length >= 8) return excerpts;
    }
  }
  return excerpts;
}

app.post('/api/practice/generate', async (req, res) => {
  const { workspaceKey } = contextFor(req);
  const kind: PracticeKind = req.body?.kind === 'viva' ? 'viva' : 'mcq';
  const requested = Number(req.body?.count);
  const count = Math.min(10, Math.max(1, Number.isFinite(requested) ? Math.round(requested) : kind === 'mcq' ? 5 : 6));
  const documentIds = Array.isArray(req.body?.documentIds)
    ? req.body.documentIds.filter((value: unknown): value is string => typeof value === 'string').slice(0, 20)
    : undefined;

  const excerpts = practiceExcerpts(workspaceKey, documentIds);
  if (excerpts.length === 0) {
    res.status(400).json({
      error: 'No document text is available. Upload a PDF, PPTX or DOCX file first, then try again.',
    });
    return;
  }

  const config = readLlmConfig();
  let questions: PracticeQuestion[] | null = null;
  let mode: 'llm' | 'deterministic' = 'deterministic';
  let model: string | null = null;
  let fallbackReason: string | null = null;

  if (config.apiKey) {
    try {
      const result = await generatePracticeWithLlm(kind, count, excerpts, config);
      questions = result.questions;
      mode = 'llm';
      model = result.model;
    } catch (error) {
      fallbackReason = (error as Error).message;
    }
  } else {
    fallbackReason = `No ${config.keyName} is configured, so Mnemo used its local question builder.`;
  }

  if (!questions) {
    try {
      questions = deterministicPractice(kind, count, excerpts);
    } catch (error) {
      res.status(422).json({ error: (error as Error).message });
      return;
    }
  }

  res.json({ kind, questions, mode, model, fallbackReason });
});

app.get('/api/state', (req, res) => {
  const { engine, principal } = contextFor(req);
  res.json(snapshot(engine, principal));
});

app.post('/api/memories', (req, res) => {
  const { engine, principal } = contextFor(req);
  const outcome = engine.addMemory({
    ...(req.body as NewMemoryInput),
    actorId: principal.kind === 'account' ? 'owner' : 'demo-visitor',
  });
  res.status(201).json({ outcome, state: snapshot(engine, principal) });
});

app.patch('/api/memories/:id', (req, res) => {
  const { engine, principal } = contextFor(req);
  const memory = engine.updateMemory(
    req.params.id,
    {
      content: req.body?.content,
      category: req.body?.category,
      confidence: req.body?.confidence,
      tags: req.body?.tags,
    },
    'owner',
  );
  res.json({ memory, state: snapshot(engine, principal) });
});

app.post('/api/memories/:id/confirm', (req, res) => {
  const { engine, principal } = contextFor(req);
  const outcome = engine.confirmConflict(req.params.id, Boolean(req.body?.accept), 'owner');
  res.json({ outcome, state: snapshot(engine, principal) });
});

app.post('/api/memories/:id/verify', (req, res) => {
  const { engine, principal } = contextFor(req);
  const memory = engine.verifyMemory(req.params.id, 'owner');
  res.json({ memory, state: snapshot(engine, principal) });
});

app.post('/api/memories/:id/forget', (req, res) => {
  const { engine, principal } = contextFor(req);
  const receipt = engine.forget(req.params.id, {
    reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : undefined,
    actorId: 'owner',
  });
  res.json({ receipt, state: snapshot(engine, principal) });
});

app.post('/api/receipts/:id/verify', (req, res) => {
  const { engine, principal } = contextFor(req);
  const receipt = engine.verifyDeletion(req.params.id);
  res.json({ receipt, state: snapshot(engine, principal) });
});

app.post('/api/retrieve', (req, res) => {
  const { engine, principal } = contextFor(req);
  const { query, agentId, limit, at, category } = req.body ?? {};
  if (typeof query !== 'string' || query.trim().length < 2) {
    res.status(400).json({ error: 'Query must be at least 2 characters.' });
    return;
  }
  if (query.length > 500) {
    res.status(400).json({ error: 'Query must be at most 500 characters.' });
    return;
  }
  const response = engine.retrieve({
    query,
    agentId: typeof agentId === 'string' ? agentId : 'owner',
    limit: typeof limit === 'number' ? limit : 5,
    at: typeof at === 'string' ? at : undefined,
    category: MEMORY_CATEGORIES.includes(category as MemoryCategory) ? (category as MemoryCategory) : undefined,
  });
  res.json({ response, state: snapshot(engine, principal) });
});

app.post('/api/ingest', async (req, res) => {
  const { engine, principal } = contextFor(req);
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  const useLlm = req.body?.useLlm !== false;
  if (text.trim().length < 3) {
    res.status(400).json({ error: 'Text must be at least 3 characters.' });
    return;
  }
  if (text.length > 4000) {
    res.status(400).json({ error: 'Text must be at most 4000 characters.' });
    return;
  }

  const config = readLlmConfig();
  let candidates: NewMemoryInput[] = [];
  let extractor: 'llm' | 'deterministic' = 'deterministic';
  let fallbackReason: string | null = null;

  if (useLlm && config.apiKey) {
    try {
      candidates = await extractWithLlm(text, config);
      extractor = 'llm';
    } catch (error) {
      fallbackReason = (error as Error).message;
    }
  } else if (useLlm) {
    fallbackReason = `No ${config.keyName} is configured, so the deterministic extractor ran.`;
  }

  if (extractor === 'deterministic') {
    candidates = extractDeterministic(text).map((candidate) => ({
      content: candidate.content,
      category: candidate.category,
      subject: candidate.subject,
      tags: candidate.tags,
      origin: candidate.origin,
      confidence: candidate.confidence,
      source: candidate.source,
      rationale: candidate.rationale,
    }));
  }

  const result = engine.ingest(text, candidates, 'owner');
  res.json({ ...result, extractor, fallbackReason, state: snapshot(engine, principal) });
});

// ---------------------------------------------------------------------- chat

app.post('/api/chat', chatHandler);

app.get('/api/conversations', (req, res) => {
  const { engine } = contextFor(req);
  res.json({
    conversations: engine.state.conversations.map((c) => ({
      id: c.id,
      title: c.title,
      agentId: c.agentId,
      messages: c.messages.length,
      updatedAt: c.updatedAt,
    })),
  });
});

app.get('/api/conversations/:id', (req, res) => {
  const { engine } = contextFor(req);
  const conversation = engine.store.conversation(req.params.id);
  if (!conversation) {
    res.status(404).json({ error: 'Conversation not found in this workspace.' });
    return;
  }
  res.json({ conversation });
});

app.delete('/api/conversations/:id', (req, res) => {
  const { engine } = contextFor(req);
  const removed = engine.store.removeConversation(req.params.id);
  if (!removed) {
    res.status(404).json({ error: 'Conversation not found in this workspace.' });
    return;
  }
  res.json({ ok: true });
});

// --------------------------------------------------------------- permissions

app.post('/api/agents/:id/permissions', (req, res) => {
  const { engine, principal } = contextFor(req);
  const body = req.body ?? {};
  if (body.approved !== true) {
    res.status(400).json({ error: 'A permission change needs explicit approval.' });
    return;
  }
  const patch: Partial<AgentPermissions> = {};
  if (body.permissions && typeof body.permissions === 'object') {
    if (Array.isArray(body.permissions.categories) || body.permissions.categories === 'all') {
      patch.categories = body.permissions.categories;
    }
    if (Array.isArray(body.permissions.deniedCategories)) {
      patch.deniedCategories = body.permissions.deniedCategories;
    }
    if (typeof body.permissions.allowExplicitOnly === 'boolean') {
      patch.allowExplicitOnly = body.permissions.allowExplicitOnly;
    }
  }
  const agent = engine.setAgentPermissions(req.params.id, patch, { actorId: 'owner', approved: true });
  res.json({ agent, state: snapshot(engine, principal) });
});

app.post('/api/permission-requests', (req, res) => {
  const { engine, principal } = contextFor(req);
  const request = engine.requestPermission({
    agentId: String(req.body?.agentId ?? ''),
    category: MEMORY_CATEGORIES.includes(req.body?.category) ? req.body.category : null,
    memoryId: typeof req.body?.memoryId === 'string' ? req.body.memoryId : null,
    reason: String(req.body?.reason ?? 'No reason given.').slice(0, 300),
  });
  res.json({ request, state: snapshot(engine, principal) });
});

app.post('/api/permission-requests/:id/decide', (req, res) => {
  const { engine, principal } = contextFor(req);
  const request = engine.decidePermissionRequest(req.params.id, req.body?.approve === true, 'owner');
  res.json({ request, state: snapshot(engine, principal) });
});

app.get('/api/lifecycle', (req, res) => {
  const { engine, principal } = contextFor(req);
  res.json({ lifecycle: engine.lifecyclePreview(), state: snapshot(engine, principal) });
});

// ------------------------------------------------------------------ passport

app.post('/api/passport/export', async (req, res) => {
  const { engine, principal } = contextFor(req);
  const pkg = buildPassport(engine, {
    memoryIds: Array.isArray(req.body?.memoryIds) ? req.body.memoryIds : undefined,
    includeAgents: req.body?.includeAgents !== false,
    includeHistory: req.body?.includeHistory !== false,
  });
  const passphrase = typeof req.body?.passphrase === 'string' ? req.body.passphrase : '';
  if (passphrase.length > 0) {
    const { encryptPassport } = await import('../shared/passport');
    const encrypted = await encryptPassport(pkg, passphrase);
    res.json({ package: encrypted, json: stringifyPackage(encrypted), encrypted: true, state: snapshot(engine, principal) });
    return;
  }
  res.json({ package: pkg, json: stringifyPackage(pkg), encrypted: false, state: snapshot(engine, principal) });
});

app.post('/api/passport/preview', async (req, res) => {
  const { engine } = contextFor(req);
  const preview = await previewImport(engine, req.body?.package, req.body?.passphrase);
  res.json({ preview });
});

app.post('/api/passport/import', async (req, res) => {
  const { engine, principal } = contextFor(req);
  const report = await importPassport(engine, req.body?.package, {
    policy: req.body?.policy ?? 'newer_wins',
    passphrase: req.body?.passphrase,
  });
  res.json({ report, state: snapshot(engine, principal) });
});

/**
 * Agent A -> Agent B demonstration.
 *
 * Agent A is the current workspace. Agent B is a brand new isolated instance
 * built in this process, with its own empty memory table. The package really
 * travels through export -> validation -> import -> retrieval.
 */
app.post('/api/portability/demo', async (req, res) => {
  const { engine, principal } = contextFor(req);
  const started = Date.now();
  const sourceMemories = engine.state.memories.filter((m) => m.status === 'active');
  if (sourceMemories.length === 0) {
    res.status(400).json({ error: 'This workspace has no active memory to export.' });
    return;
  }
  const ids = Array.isArray(req.body?.memoryIds) && req.body.memoryIds.length > 0
    ? req.body.memoryIds
    : sourceMemories.map((m) => m.id);
  const pkg = buildPassport(engine, { memoryIds: ids, includeAgents: true });
  const json = stringifyPackage(pkg);

  const agentB = new MnemoEngine(MnemoStore.empty());
  agentB.seedAgents();
  const report = await importPassport(agentB, JSON.parse(json), { policy: 'newer_wins' });

  const query =
    typeof req.body?.query === 'string' && req.body.query.trim().length >= 2
      ? req.body.query
      : sourceMemories[0].content.split(/\s+/).slice(0, 6).join(' ');
  const retrieval = agentB.retrieve({ query, agentId: 'owner', limit: 3 });

  res.json({
    package: {
      kind: pkg.kind,
      schemaVersion: pkg.schemaVersion,
      checksum: pkg.checksum,
      memories: pkg.memories.length,
      bytes: Buffer.byteLength(json, 'utf8'),
    },
    report,
    query,
    agentB: {
      instanceId: agentB.instanceId(),
      memories: agentB.state.memories.length,
      results: retrieval.results.map((r) => ({
        content: r.memory.content,
        score: r.score,
        reasons: r.reasons,
        origin: r.memory.origin,
      })),
      blocked: retrieval.blocked.length,
    },
    latencyMs: Date.now() - started,
    principal,
  });
});

// ----------------------------------------------------------------------- lab

app.post('/api/lab/run', async (req, res) => {
  const { engine, principal } = contextFor(req);
  const report = await runLab();
  res.json({ report, state: snapshot(engine, principal) });
});

app.post('/api/demo/reset', (req, res) => {
  const token = bearer(req);
  const account = token ? accounts.authenticate(token) : null;
  if (account) {
    const engine = accounts.engineFor(account);
    engine.state.memories = [];
    engine.state.accessLogs = [];
    engine.state.decisions = [];
    engine.state.receipts = [];
    engine.state.permissionRequests = [];
    engine.state.conversations = [];
    engine.store.rebuildDerivedLayers();
    engine.seedAgents();
    engine.store.notify();
    documents.deleteAll(account.workspaceId);
    notes.deleteAll(account.workspaceId);
    res.json({ state: snapshot(engine, { kind: 'account', email: account.email }) });
    return;
  }
  demoEngine = createDemoEngine(true);
  attachPersistence(demoEngine.store, { filePath: DATA_FILE });
  res.json({ state: snapshot(demoEngine, { kind: 'demo', email: null }) });
});

// --------------------------------------------------------------- static + 404

const dist = resolve('dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(resolve(dist, 'index.html'));
  });
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Unknown API route.' });
});

app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof MnemoValidationError) {
    res.status(400).json({ error: error.message, issues: error.issues });
    return;
  }
  if (error instanceof AccountError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof DocumentParseError || error instanceof DocumentStoreError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof NoteStoreError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof multer.MulterError) {
    res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
      error:
        error.code === 'LIMIT_FILE_SIZE'
          ? 'The file is larger than 15 MB. Upload a smaller file.'
          : 'The upload could not be read. Send one file in the "file" field.',
    });
    return;
  }
  console.error('[mnemo] request failed:', error);
  const message =
    process.env.NODE_ENV === 'production' ? 'Unexpected server error.' : error.message || 'Unexpected server error.';
  res.status(500).json({ error: message });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[mnemo] API on http://localhost:${PORT} (demo data: ${DATA_FILE})`);
  console.log(`[mnemo] accounts: ${accounts.accountCount()} (${ACCOUNTS_FILE})`);
  const status = llmStatus(readLlmConfig());
  console.log(
    `[mnemo] model mode: ${status.mode}` +
      (status.configured ? ` (${status.provider}, ${status.model})` : ` (set ${status.keyName} to enable live AI)`),
  );
});
