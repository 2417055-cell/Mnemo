import type { LabReport } from '../shared/lab';
import type { DocumentSummary } from '../shared/documents';
import type { Note } from '../shared/notes';
import type { PracticeKind, PracticeQuestion } from '../shared/practice';
import type { AddOutcome, LifecyclePreview } from '../shared/engine';
import type { TurnResult } from '../shared/agent';
import type {
  Agent,
  AgentPermissions,
  Conversation,
  DeletionReceipt,
  EngineState,
  ImportPreview,
  ImportReport,
  Memory,
  MemoryCategory,
  NewMemoryInput,
  PassportPackage,
  PermissionRequest,
  RetrievalResponse,
} from '../shared/types';

export interface LlmStatus {
  configured: boolean;
  provider: 'gemini' | 'openai-compatible' | 'none';
  model: string | null;
  mode: 'llm' | 'deterministic';
  keyName?: string;
}

export interface Stats {
  total: number;
  active: number;
  pending: number;
  superseded: number;
  expired: number;
  inferred: number;
  explicit: number;
  avgConfidence: number;
  agents: number;
  receipts: number;
  verifiedDeletions: number;
  tokensStored: number;
  conversations: number;
  chatTurns: number;
  subjectDuplicates: number;
}

export interface Principal {
  kind: 'account' | 'demo';
  email: string | null;
}

export interface Snapshot {
  state: EngineState;
  stats: Stats;
  lifecycle: LifecyclePreview;
  llm: LlmStatus;
  categories: MemoryCategory[];
  serverTime: string;
  principal: Principal;
}

export interface PublicAccount {
  email: string;
  /** Missing on older accounts until the user adds it. */
  firstName: string | null;
  createdAt: string;
}

const TOKEN_KEY = 'mnemo.session.token';

let token: string | null = (() => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
})();

export function setSessionToken(next: string | null): void {
  token = next;
  try {
    if (next) localStorage.setItem(TOKEN_KEY, next);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private browsing can block storage; the session still works in memory.
  }
}

export function hasSessionToken(): boolean {
  return Boolean(token);
}

async function requestMultipart<T>(path: string, form: FormData): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method: 'POST', headers, body: form });
  } catch {
    throw new Error('Cannot reach the Mnemo API. Is the server running?');
  }
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : `Upload failed with ${response.status}`);
  }
  return payload as T;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { headers, ...init });
  } catch {
    throw new Error('Cannot reach the Mnemo API. Is the server running?');
  }
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const message = typeof payload.error === 'string' ? payload.error : `Request failed with ${response.status}`;
    const details = Array.isArray(payload.issues) ? ` (${payload.issues.join(' ')})` : '';
    throw new Error(`${message}${details}`);
  }
  return payload as T;
}

export interface PortabilityDemo {
  package: { kind: string; schemaVersion: number; checksum: string; memories: number; bytes: number };
  report: ImportReport;
  query: string;
  agentB: {
    instanceId: string;
    memories: number;
    results: { content: string; score: number; reasons: string[]; origin: string }[];
    blocked: number;
  };
  latencyMs: number;
}

export const api = {
  getState: () => request<Snapshot>('/state'),

  register: (email: string, password: string, firstName: string) =>
    request<{ token: string; account: PublicAccount; state: Snapshot }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, firstName }),
    }),
  setFirstName: (firstName: string) =>
    request<{ account: PublicAccount; principal: Principal }>('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ firstName }),
    }),
  login: (email: string, password: string) =>
    request<{ token: string; account: PublicAccount; state: Snapshot }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: () => request<{ account: PublicAccount | null; principal: Principal }>('/auth/me'),

  listDocuments: () =>
    request<{ documents: DocumentSummary[]; requiresAccount: boolean }>('/documents'),
  uploadDocument: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return requestMultipart<{
      document: DocumentSummary;
      documents: DocumentSummary[];
      memoryNote: string;
    }>('/documents', form);
  },
  deleteDocument: (id: string) =>
    request<{
      ok: boolean;
      removed: DocumentSummary;
      answersRemoved: number;
      documents: DocumentSummary[];
      memoryNote: string;
    }>(`/documents/${id}`, { method: 'DELETE' }),

  chat: (payload: {
    message: string;
    agentId?: string;
    conversationId?: string;
    useLlm?: boolean;
    /** Uploaded documents the question is about. Omit to search all. */
    documentIds?: string[];
  }) =>
    request<TurnResult & { state: Snapshot }>('/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listConversations: () =>
    request<{ conversations: { id: string; title: string; agentId: string; messages: number; updatedAt: string }[] }>(
      '/conversations',
    ),
  getConversation: (id: string) => request<{ conversation: Conversation }>(`/conversations/${id}`),
  deleteConversation: (id: string) => request<{ ok: boolean }>(`/conversations/${id}`, { method: 'DELETE' }),

  listNotes: () => request<{ notes: Note[] }>('/notes'),
  createNote: (input: { title: string; content: string; subject?: string; origin?: 'manual' | 'chat' }) =>
    request<{ note: Note; notes: Note[] }>('/notes', { method: 'POST', body: JSON.stringify(input) }),
  updateNote: (id: string, patch: { title?: string; content?: string; subject?: string }) =>
    request<{ note: Note; notes: Note[] }>(`/notes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteNote: (id: string) =>
    request<{ ok: boolean; removed: Note; notes: Note[] }>(`/notes/${id}`, { method: 'DELETE' }),

  generatePractice: (payload: { kind: PracticeKind; count?: number; documentIds?: string[] }) =>
    request<{
      kind: PracticeKind;
      questions: PracticeQuestion[];
      mode: 'llm' | 'deterministic';
      model: string | null;
      fallbackReason: string | null;
    }>('/practice/generate', { method: 'POST', body: JSON.stringify(payload) }),

  addMemory: (input: NewMemoryInput) =>
    request<{ outcome: AddOutcome; state: Snapshot }>('/memories', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateMemory: (id: string, patch: Record<string, unknown>) =>
    request<{ memory: Memory; state: Snapshot }>(`/memories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  confirmConflict: (id: string, accept: boolean) =>
    request<{ outcome: AddOutcome; state: Snapshot }>(`/memories/${id}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ accept }),
    }),
  verifyMemory: (id: string) =>
    request<{ memory: Memory; state: Snapshot }>(`/memories/${id}/verify`, { method: 'POST' }),
  forget: (id: string, reason: string) =>
    request<{ receipt: DeletionReceipt; state: Snapshot }>(`/memories/${id}/forget`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  verifyReceipt: (id: string) =>
    request<{ receipt: DeletionReceipt; state: Snapshot }>(`/receipts/${id}/verify`, { method: 'POST' }),
  retrieve: (payload: { query: string; agentId: string; limit?: number; at?: string; category?: string }) =>
    request<{ response: RetrievalResponse; state: Snapshot }>('/retrieve', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  ingest: (text: string, useLlm: boolean) =>
    request<{
      outcomes: AddOutcome[];
      refusal: string | null;
      extractor: 'llm' | 'deterministic';
      fallbackReason: string | null;
      state: Snapshot;
    }>('/ingest', { method: 'POST', body: JSON.stringify({ text, useLlm }) }),
  setPermissions: (agentId: string, permissions: Partial<AgentPermissions>) =>
    request<{ agent: Agent; state: Snapshot }>(`/agents/${agentId}/permissions`, {
      method: 'POST',
      body: JSON.stringify({ permissions, approved: true }),
    }),
  requestPermission: (payload: { agentId: string; category?: string | null; memoryId?: string | null; reason: string }) =>
    request<{ request: PermissionRequest; state: Snapshot }>('/permission-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  decidePermission: (id: string, approve: boolean) =>
    request<{ request: PermissionRequest; state: Snapshot }>(`/permission-requests/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ approve }),
    }),
  lifecycle: () => request<{ lifecycle: LifecyclePreview; state: Snapshot }>('/lifecycle'),
  exportPassport: (payload: { memoryIds?: string[]; passphrase?: string; includeAgents?: boolean; includeHistory?: boolean }) =>
    request<{ package: PassportPackage | Record<string, unknown>; json: string; encrypted: boolean; state: Snapshot }>(
      '/passport/export',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  previewImport: (payload: { package: unknown; passphrase?: string }) =>
    request<{ preview: ImportPreview }>('/passport/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importPassport: (payload: { package: unknown; passphrase?: string; policy?: string }) =>
    request<{ report: ImportReport; state: Snapshot }>('/passport/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  portabilityDemo: (payload: { memoryIds?: string[]; query?: string }) =>
    request<PortabilityDemo>('/portability/demo', { method: 'POST', body: JSON.stringify(payload) }),
  runLab: () => request<{ report: LabReport; state: Snapshot }>('/lab/run', { method: 'POST' }),
  resetDemo: () => request<{ state: Snapshot }>('/demo/reset', { method: 'POST' }),
};
